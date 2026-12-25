import { publicValueConstructors } from './public-value-constructors.js'
import { supportUnder, utf8C } from '../support/range-comparisons.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import {
  catalogCompositeType,
  compositeContainerProfile,
} from '../../src/sql-semantics/composite-profiles.js'
import { readCompositeFixture, readCompositeArrayFixture } from './check-composite-fixtures.js'
import { decodeCatalogVector } from './check-catalog-vector-fixtures.js'
import { readMultirangeFixture } from './check-multirange-fixtures.js'
import { WorldCheckOracles } from './check-world-oracles.js'
import { captureRegexCharacterProfile } from '../../tools/check-rust/regex-profile.js'
import { checkGoCacheDirectory } from '../../tools/check-rust/go-cache.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Node } from 'libpg-query'
import { PGlite } from '@electric-sql/pglite'
import { plpgsql_check } from '@electric-sql/pglite-plpgsql-check'
import { getStatements, parseSql } from '../../src/ast.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot, ColumnInfo } from '../../src/catalog/types.js'
import { catalogCheckGroups } from '../../src/sql-semantics/catalog-checks.js'
import { type TypescriptCodec, typescriptCodec } from '../../src/codegen/typescript/sql/codecs.js'
import {
  enumType,
  arrayElementBaseType,
  isRangeType,
  isMultirangeType,
  isCatalogVectorType,
  isArrayLikeType,
  arrayLikeElementType,
} from '../../src/sql-semantics/expressions.js'
import {
  rangeTypeProfile,
  multirangeTypeProfile,
  rangeContainerKind,
} from '../../src/sql-semantics/range-profiles.js'
import {
  arrayElementFamily,
  rangeBoundProfiles,
  arrayElementIdentity,
} from '../../src/codegen/shared/check-array-types.js'
import { type RangeInputPayload, rangeTypescriptInput } from '../../tools/check-rust/range-input.js'
import {
  type OwnedArrayInputPayload,
  arrayTypescriptInput,
} from '../../tools/check-rust/array-input.js'
import { multirangeTypescriptInput } from '../../tools/check-rust/multirange-input.js'
import { compositeTypescriptInput } from '../../tools/check-rust/composite-input.js'
import { checkEntryInputs, entryNullness, substitutableChecks } from './check-world-entries.js'
import {
  catalogDateType,
  catalogArrayType,
  catalogVectorType,
  catalogRangeType,
  catalogMultirangeType,
  catalogTemporalType,
  catalogNumericType,
  catalogUuidType,
  catalogBaseScalarType,
  catalogFloatType,
  catalogPointType,
  catalogLineType,
  catalogLsegType,
  catalogXidType,
  catalogCidType,
  catalogTidType,
  catalogInternalCharType,
  catalogPgLsnType,
  catalogXid8Type,
  catalogSnapshotType,
  catalogJsonType,
  catalogJsonbType,
  catalogJsonpathType,
  catalogXmlType,
  catalogOidType,
  catalogMoneyType,
  catalogPolygonType,
  catalogPathType,
  catalogCircleType,
  catalogBoxType,
} from '../../src/sql-semantics/catalog-types.js'
import { createCodegenTargets } from '../../src/codegen/registry.js'
import type { CodegenSchemaInput, CodegenTarget } from '../../src/codegen/target.js'
import type { GoEvaluatorUse } from '../../src/codegen/go/evaluator.js'
import { goSchemaDirectory } from '../../src/codegen/go/names.js'
import { typescriptSchemaDirectory } from '../../src/codegen/typescript/paths.js'
import { renderTypescriptSchemaChecks } from '../../src/codegen/typescript/schema.js'
import { renderGoCheckTests, type GoCheckCase } from './check-codegen.js'
import { typeName } from '../../src/codegen/typescript/type-mapping.js'
import { parseConfigString } from '../../src/config/loader.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import { createExpressionEvaluator } from '../../src/query/expression-evaluation.js'
import { analyzeSchemaDomains, analyzeSchemaRelations } from '../../src/schema-analysis.js'
import { worldPurpose } from '../unit/query/world-purpose.js'
import { deparseWorldSql, worldSourceDigest } from '../../scripts/check-measurements/worlds.js'
import {
  readRangeFixture,
  readRangeBoundCell,
  rangeBoundProjection,
  rangeBoundCell,
} from './check-range-fixtures.js'
// @ts-expect-error -- Espalier input policy is a runtime JavaScript rule.
import { constantInput } from '../unit/query/espalier/worlds/[world]/check-seed.sql.mjs'
import type { CheckResult } from '../support/check-server-results.js'
import { zoneFilesDecide } from './check-declared-temporal-input.js'
import { evaluating } from './check-evaluations.js'
import { declareGenerated } from '../support/declared-settings.js'
import { writeGoModule } from '../support/go-module.js'
import { goRuntimeModule } from '../../src/codegen/go/runtime-source.js'

const run = promisify(execFile)
// Exploratory measurements point the runner at generated worlds; their report sits beside them
// and never stands for the maintained corpus.
const worldsOverride = process.env['PGSID_CHECK_WORLDS_DIRECTORY']
const worldsDirectory = worldsOverride
  ? resolve(worldsOverride)
  : fileURLToPath(new URL('../unit/query/worlds/', import.meta.url))
const worldsRoot = pathToFileURL(worldsDirectory + '/')
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
type Result = {
  constraint: string
  message?: string
  result: { certain: boolean; value?: boolean | null; error?: string; unimplemented?: boolean }
}
type OracleOutcome = boolean | null | { error: string }
type Case = {
  name: string
  schema: string
  relation: string
  sql: string
  values: Map<string, Node>
}
const availableWorlds = (await readdir(worldsDirectory, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => ({ name: entry.name, schema: 'world_' + entry.name }))
  .sort((left, right) => left.name.localeCompare(right.name))
const selectedWorldNames = process.env['PGSID_CHECK_WORLDS']?.split(',')
if (
  selectedWorldNames &&
  (selectedWorldNames.some((name) => !availableWorlds.some((world) => world.name === name)) ||
    new Set(selectedWorldNames).size !== selectedWorldNames.length)
)
  throw new Error(
    'PGSID_CHECK_WORLDS must name distinct existing world directories, separated by commas',
  )
const worlds = selectedWorldNames
  ? availableWorlds.filter((world) => selectedWorldNames.includes(world.name))
  : availableWorlds
const scoped = selectedWorldNames !== undefined || worldsOverride !== undefined
const reportDirectory = worldsOverride
  ? join(dirname(worldsDirectory), 'report')
  : fileURLToPath(
      new URL(
        selectedWorldNames
          ? '../../artifacts/check-worlds/scoped/' +
              worlds.map((world) => world.name).join('+') +
              '/'
          : '../../artifacts/check-worlds/',
        import.meta.url,
      ),
    )

const cases: Case[] = []
const checkWorlds = new Set<string>()
const catalogDependentChecks = new Set([
  'world_014_shipment_defaults.shipment_stage_decisions.stage_selected_hash',
  'world_014_shipment_defaults.shipment_stage_decisions.stage_selected_seeded_hash',
])
// Checks reading uuid_cmp of two different identifiers, a memcmp result whose magnitude the
// server's build decides, which no setting declares: every row comparing different identifiers
// waits on it.
const buildDependentChecks = new Set([
  'world_016_device_identifiers.device_identifiers.identifier_comparison',
])
const platformDependentCases = new Map<string, string>([
  [
    '025_sensor_measurements/magnitude_nan_root/calibrated_magnitude_wire',
    'world_025_sensor_measurements.calibrated_magnitudes.calibrated_magnitude_wire',
  ],
  [
    '027_survey_positions/import_nan_coordinate/import_wire',
    'world_027_survey_positions.survey_imports.import_wire',
  ],
  [
    '027_survey_positions/measurement_nan_coordinates/measurement_distance',
    'world_027_survey_positions.survey_measurements.measurement_distance',
  ],
  [
    '028_axis_guides/import_nan_coefficients/import_wire',
    'world_028_axis_guides.guide_imports.import_wire',
  ],
  [
    '028_axis_guides/projection_nan_point/projection_distance',
    'world_028_axis_guides.guide_projections.projection_distance',
  ],
  [
    '028_axis_guides/projection_nan_axis/projection_distance',
    'world_028_axis_guides.guide_projections.projection_distance',
  ],
  [
    '028_axis_guides/projection_infinite_point/projection_distance',
    'world_028_axis_guides.guide_projections.projection_distance',
  ],
])
// Cases whose wire encoding depends on client_encoding were listed here before the harness
// declared clientEncoding: 'UTF8' matching PGlite's session.
const sessionDependentCases = new Map<string, string>()
const binaryContextCases = new Map([...platformDependentCases, ...sessionDependentCases])
// Checks reading an XML value sent as a parameter that is content and no document: the session's XML
// option decides whether the server takes it, so the check waits on that option. Derived per case
// from the server's own answer.
const xmlOptionCases = new Map<string, string>()
const arraySortContextCases = new Map<string, string>([
  [
    '043_lane_allocations/sorted_precision_ambiguous_ties/sorted_precision_text',
    'world_043_lane_allocations.lane_sorted_precision.sorted_precision_text',
  ],
])
// Checks reading a zone name the bundled zone data lack, as a value of the row: pg_tzset looks a
// name up as a file of the deployment's zone directory before it reads it as a rule, so what the
// name means is the deployment's.
const zoneFileCases = new Map<string, { constraint: string; zone: string }>([
  [
    '011_flight_arrivals/arrival_zone_offset_out_of_range/arrival_interpretation',
    {
      constraint: 'world_011_flight_arrivals.flight_arrivals.arrival_interpretation',
      zone: 'UTC168',
    },
  ],
  [
    '011_flight_arrivals/display_zone_minutes_out_of_range/displayed_arrival',
    { constraint: 'world_011_flight_arrivals.arrival_displays.displayed_arrival', zone: 'GMT8:70' },
  ],
  [
    '011_flight_arrivals/fixed_posix_offset_arrival/arrival_interpretation',
    {
      constraint: 'world_011_flight_arrivals.flight_arrivals.arrival_interpretation',
      zone: 'UTC+02:30',
    },
  ],
  [
    '011_flight_arrivals/zoned_bucket_fixed_seconds/arrival_timezone_bucket',
    {
      constraint: 'world_011_flight_arrivals.arrival_calendar_zone_buckets.arrival_timezone_bucket',
      zone: '-02:30:45',
    },
  ],
  [
    '011_flight_arrivals/zoned_bucket_invalid_zone/arrival_timezone_bucket',
    {
      constraint: 'world_011_flight_arrivals.arrival_calendar_zone_buckets.arrival_timezone_bucket',
      zone: '+168',
    },
  ],
  [
    '011_flight_arrivals/zoned_bucket_lower_boundary/arrival_timezone_bucket',
    {
      constraint: 'world_011_flight_arrivals.arrival_calendar_zone_buckets.arrival_timezone_bucket',
      zone: '+167:59:60',
    },
  ],
  [
    '011_flight_arrivals/zoned_bucket_upper_boundary/arrival_timezone_bucket',
    {
      constraint: 'world_011_flight_arrivals.arrival_calendar_zone_buckets.arrival_timezone_bucket',
      zone: '-167:59:60',
    },
  ],
  [
    '026_shift_schedules/zoned_calendar_invalid_zone_before_infinity/zoned_calendar_add',
    {
      constraint: 'world_026_shift_schedules.zoned_calendar_adjustments.zoned_calendar_add',
      zone: 'UTC+168',
    },
  ],
  [
    '026_shift_schedules/zoned_calendar_invalid_zone_before_infinity/zoned_calendar_return',
    {
      constraint: 'world_026_shift_schedules.zoned_calendar_adjustments.zoned_calendar_return',
      zone: 'UTC+168',
    },
  ],
  [
    '026_shift_schedules/zoned_calendar_invalid_zone_before_infinity/zoned_calendar_subtract',
    {
      constraint: 'world_026_shift_schedules.zoned_calendar_adjustments.zoned_calendar_subtract',
      zone: 'UTC+168',
    },
  ],
  [
    '044_inspection_records/CalendarConstructorPosixOffset/calendar_constructor_array',
    {
      constraint:
        'world_044_inspection_records.inspection_calendar_instants.calendar_constructor_array',
      zone: 'UTC+02',
    },
  ],
  [
    '044_inspection_records/CalendarConstructorPosixOffset/calendar_constructor_zone',
    {
      constraint:
        'world_044_inspection_records.inspection_calendar_instants.calendar_constructor_zone',
      zone: 'UTC+02',
    },
  ],
  [
    '044_inspection_records/ClockZoneNumeric/clock_zone_array',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_array',
      zone: '+02',
    },
  ],
  [
    '044_inspection_records/ClockZoneNumeric/clock_zone_projection',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_projection',
      zone: '+02',
    },
  ],
  [
    '044_inspection_records/ClockZoneOutOfRange/clock_zone_array',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_array',
      zone: '+168',
    },
  ],
  [
    '044_inspection_records/ClockZoneOutOfRange/clock_zone_projection',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_projection',
      zone: '+168',
    },
  ],
  [
    '044_inspection_records/ClockZoneWideResult/clock_zone_array',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_array',
      zone: '+167:59:60',
    },
  ],
  [
    '044_inspection_records/ClockZoneWideResult/clock_zone_projection',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_projection',
      zone: '+167:59:60',
    },
  ],
  [
    '044_inspection_records/ExplicitZoneProjectionInvalid/explicit_zone_attach',
    {
      constraint: 'world_044_inspection_records.inspection_zone_projections.explicit_zone_attach',
      zone: '+168',
    },
  ],
  [
    '044_inspection_records/ExplicitZoneProjectionInvalid/explicit_zone_project',
    {
      constraint: 'world_044_inspection_records.inspection_zone_projections.explicit_zone_project',
      zone: '+168',
    },
  ],
  [
    '044_inspection_records/ExplicitZoneProjectionInvalid/explicit_zone_project_record',
    {
      constraint:
        'world_044_inspection_records.inspection_zone_projections.explicit_zone_project_record',
      zone: '+168',
    },
  ],
  [
    '044_inspection_records/ExplicitZoneProjectionNumeric/explicit_zone_attach',
    {
      constraint: 'world_044_inspection_records.inspection_zone_projections.explicit_zone_attach',
      zone: '+02',
    },
  ],
  [
    '044_inspection_records/ExplicitZoneProjectionNumeric/explicit_zone_project',
    {
      constraint: 'world_044_inspection_records.inspection_zone_projections.explicit_zone_project',
      zone: '+02',
    },
  ],
  [
    '044_inspection_records/ExplicitZoneProjectionNumeric/explicit_zone_project_record',
    {
      constraint:
        'world_044_inspection_records.inspection_zone_projections.explicit_zone_project_record',
      zone: '+02',
    },
  ],
  [
    '044_inspection_records/PosixArithmeticLowercaseRule/explicit_zone_add',
    {
      constraint: 'world_044_inspection_records.inspection_zone_arithmetic.explicit_zone_add',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixArithmeticLowercaseRule/explicit_zone_array',
    {
      constraint: 'world_044_inspection_records.inspection_zone_arithmetic.explicit_zone_array',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixArithmeticLowercaseRule/explicit_zone_subtract',
    {
      constraint: 'world_044_inspection_records.inspection_zone_arithmetic.explicit_zone_subtract',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixArithmeticRuleMismatch/explicit_zone_add',
    {
      constraint: 'world_044_inspection_records.inspection_zone_arithmetic.explicit_zone_add',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixArithmeticRuleMismatch/explicit_zone_array',
    {
      constraint: 'world_044_inspection_records.inspection_zone_arithmetic.explicit_zone_array',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixArithmeticRuleMismatch/explicit_zone_subtract',
    {
      constraint: 'world_044_inspection_records.inspection_zone_arithmetic.explicit_zone_subtract',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixClockEqualOffsets/clock_zone_array',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_array',
      zone: 'abc3bcd3,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixClockEqualOffsets/clock_zone_projection',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_projection',
      zone: 'abc3bcd3,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixClockMismatch/clock_zone_array',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_array',
      zone: 'abc3bcd3,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixClockMismatch/clock_zone_projection',
    {
      constraint: 'world_044_inspection_records.inspection_clock_zones.clock_zone_projection',
      zone: 'abc3bcd3,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixProjectionLowercaseRule/explicit_zone_attach',
    {
      constraint: 'world_044_inspection_records.inspection_zone_projections.explicit_zone_attach',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixProjectionLowercaseRule/explicit_zone_project',
    {
      constraint: 'world_044_inspection_records.inspection_zone_projections.explicit_zone_project',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixProjectionLowercaseRule/explicit_zone_project_record',
    {
      constraint:
        'world_044_inspection_records.inspection_zone_projections.explicit_zone_project_record',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixTruncateLowercaseRule/explicit_zone_truncate',
    {
      constraint: 'world_044_inspection_records.inspection_zone_truncation.explicit_zone_truncate',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
  [
    '044_inspection_records/PosixTruncateLowercaseRule/explicit_zone_truncate_array',
    {
      constraint:
        'world_044_inspection_records.inspection_zone_truncation.explicit_zone_truncate_array',
      zone: 'abc3bcd2,m3.2.0,m11.1.0',
    },
  ],
])
const declaredValueContextCases = new Map<string, string>([
  // Translated month names lowercase the input by the ctype, and PGlite's C.UTF-8 ctype is not
  // the C ctype that would decide a default-collation parse.
  [
    '044_inspection_records/ImportedDatetimeLocalizedMonth/imported_day_value',
    'world_044_inspection_records.inspection_imported_datetimes.imported_day_value',
  ],
  ...['acl_json_scalar', 'acl_json_array', 'acl_json_record', 'acl_json_object'].map(
    (name) =>
      [
        `047_acl_entries/acl_json_catalog_text/${name}`,
        `world_047_acl_entries.acl_json_exports.${name}`,
      ] as const,
  ),
  ...['acl_json_scalar', 'acl_json_object'].map(
    (name) =>
      [
        `047_acl_entries/acl_json_null_pretty/${name}`,
        `world_047_acl_entries.acl_json_exports.${name}`,
      ] as const,
  ),
  [
    '043_lane_allocations/catalog_window_labels_requires_catalog/relation_window_label',
    'world_043_lane_allocations.lane_catalog_window_labels.relation_window_label',
  ],
  [
    '043_lane_allocations/catalog_window_labels_requires_catalog/operator_window_label',
    'world_043_lane_allocations.lane_catalog_window_labels.operator_window_label',
  ],
  [
    '043_lane_allocations/catalog_window_request_requires_catalog/request_wire',
    'world_043_lane_allocations.lane_catalog_window_requests.request_wire',
  ],
  [
    '043_lane_allocations/hash_slots_nan/readings_hash',
    'world_043_lane_allocations.lane_hashes.readings_hash',
  ],
  ...['stage_hash', 'stage_seeded_hash'].map(
    (name) =>
      [
        `043_lane_allocations/hash_stages_requires_catalog/${name}`,
        `world_043_lane_allocations.lane_stage_hashes.${name}`,
      ] as const,
  ),
  ...['reading_hash', 'reading_seeded', 'precise_hash', 'precise_seeded', 'reading_widened'].map(
    (name) =>
      [
        `025_sensor_measurements/hash_nan/${name}`,
        `world_025_sensor_measurements.hashed_readings.${name}`,
      ] as const,
  ),
  ...arraySortContextCases,
  ...[
    'regclass',
    'regcollation',
    'regconfig',
    'regdictionary',
    'regnamespace',
    'regoper',
    'regoperator',
    'regproc',
    'regprocedure',
    'regrole',
    'regtype',
    'enum',
  ].map(
    (name) =>
      [
        `041_json_documents/context_requires_data/context_${name}`,
        `world_041_json_documents.document_context_conversions.context_${name}`,
      ] as const,
  ),
])
if (binaryContextCases.size !== platformDependentCases.size + sessionDependentCases.size)
  throw new Error('Duplicate binary context case declarations')
// The rows of a check that wait on a binary context or on the deployment's zone files.
const listedDeferrals = (identity: string): number =>
  [...binaryContextCases.values()].filter((name) => name === identity).length +
  [...zoneFileCases.values()].filter(({ constraint }) => constraint === identity).length
const sourceDigest = await worldSourceDigest(worldsRoot)
for (const world of worlds) {
  if (
    worldPurpose(await readFile(join(worldsDirectory, world.name, 'schema.sql'), 'utf8')) ===
    'checks'
  )
    checkWorlds.add(world.name)
  const source = await readFile(join(worldsDirectory, world.name, 'check-seed.sql'), 'utf8')
  const statements = getStatements(await parseSql(source), Buffer.from(source))
  const labels = [...source.matchAll(/^--\s*name:\s*(\S+)\s*$/gmu)].map((match) => match[1]!)
  if (labels.length !== statements.length || new Set(labels).size !== labels.length)
    throw new Error(`${world.name}: every CHECK case needs a unique name comment`)
  for (const [index, statement] of statements.entries()) {
    const insert = 'InsertStmt' in statement.stmt ? statement.stmt.InsertStmt : undefined
    const select = insert?.selectStmt
    const rows = select && 'SelectStmt' in select ? select.SelectStmt.valuesLists : undefined
    if (
      !insert?.relation?.relname ||
      !insert.cols?.length ||
      rows?.length !== 1 ||
      insert.withClause ||
      insert.onConflictClause
    )
      throw new Error(`${world.name}: CHECK case requires a single-row INSERT VALUES`)
    const first = rows[0]!
    const values = 'List' in first ? (first.List.items ?? []) : []
    if (values.length !== insert.cols.length)
      throw new Error(`${world.name}: INSERT arity mismatch`)
    if (!values.every(constantInput))
      throw new Error(`${world.name}: CHECK case requires constant scalar inputs`)
    const label = labels[index]!
    if (insert.relation.schemaname && insert.relation.schemaname !== world.schema)
      throw new Error(`${world.name}: CHECK case must address its own world`)
    cases.push({
      name: `${world.name}/${label}`,
      schema: world.schema,
      relation: insert.relation.relname,
      sql: statement.text,
      values: new Map(
        insert.cols.map((column, index) => {
          if (!('ResTarget' in column) || !column.ResTarget.name)
            throw new Error('Missing INSERT column name')
          return [column.ResTarget.name, values[index]!]
        }),
      ),
    })
  }
}

// The evaluator functions that build the evaluator's own value of an input.
const evaluatorFunctions = {
  'checkruntime/runtime.js': [
    'arrayElementFromEnum',
    'arrayElementFromJson',
    'arrayElementFromJsonb',
    'arrayElementFromNumeric',
    'boolUnknown',
    'makeArrayValue',
    'makeBoolValue',
    'makeBoxBits',
    'makeCidValue',
    'makeCircleBits',
    'makeCoercedMultirangeValue',
    'makeCoercedRangeValue',
    'makeCompositeValue',
    'makeEnumValue',
    'makeFloat4Bits',
    'makeFloat8Bits',
    'makeInternalCharValue',
    'makeIntervalValue',
    'makeJsonValue',
    'makeJsonbValue',
    'makeLsegBits',
    'makeMoneyValue',
    'makeNumericValue',
    'makeOidValue',
    'makePathValue',
    'makePgLsnBits',
    'makePointBits',
    'makePolygonValue',
    'makeSnapshotValue',
    'makeStoredDateValue',
    'makeStoredLineBits',
    'makeStoredTimestampValue',
    'makeStoredTimestamptzValue',
    'makeTextValue',
    'makeTidValue',
    'makeTimeValue',
    'makeTimetzValue',
    'makeXid8Bits',
    'makeXidValue',
    'makeXmlValue',
    'rangeBuiltinSupport',
  ],
  'pg_catalog/operations.js': ['jsonpathFromStoredText'],
} as const
type EvaluatorFunctions<Module extends keyof typeof evaluatorFunctions> = Record<
  (typeof evaluatorFunctions)[Module][number],
  (...args: any[]) => any
>
const evaluatorValueSource = Object.entries(evaluatorFunctions)
  .map(
    ([module, names]) =>
      `export { ${names.join(', ')} } from '@pgsid/runtime/internal/evaluator/${module.replace(/\.js$/u, '')}'\n`,
  )
  .join('')

const checkOracles = new WorldCheckOracles()
// Every type the client has a parser or a serializer for, left as the server's text; it copies the
// map for each query. Other types are text already.
const serverText: Record<string, (value: string) => string> = {}

// The generated CHECK API takes public values, the shapes generated queries read from the server's
// output text. The runner reads each input as a query would, through the runtime package's codecs, and
// writes the value back the way a query sends it, to tell whether the value is exactly the input.
const publicValueSource = `import { decodeInt8, decodeXid8, decodeBool, decodeBox, decodeBytea, decodeCircle, decodeDate, decodeFloat, decodeFloat4, decodeInt2, decodeInt4, decodeOid, decodeXid, decodeCid, decodeJson, decodeLine, decodeLseg, decodeNumeric, decodePath, decodePoint, decodePolygon, decodeText, decodeTime, decodeTimestamp, decodeTimestamptz, decodeTimetz, encodeInt8, encodeXid8, encodeBool, encodeBox, encodeBytea, encodeCircle, encodeDate, encodeFloat, encodeFloat4, encodeInt2, encodeInt4, encodeOid, encodeXid, encodeCid, encodeJson, encodeLine, encodeLseg, encodeNumeric, encodePath, encodePoint, encodePolygon, encodeText, encodeTime, encodeTimestamp, encodeTimestamptz, encodeTimetz } from '@pgsid/runtime/internal/runtime'
import { decodeArray, encodeArray } from '@pgsid/runtime/internal/array-codec'
import { decodeComposite, encodeComposite } from '@pgsid/runtime/internal/composite-codec'
import { printComposite } from '@pgsid/runtime/internal/container-text'
import { decodeEnum, encodeEnum } from '@pgsid/runtime/internal/enum-codec'
import { decodeMultirange, decodeRange, encodeMultirange, encodeRange, type RangeReading } from '@pgsid/runtime/internal/range-codec'
import { decodeInterval, encodeInterval } from '@pgsid/runtime/internal/interval-codec'
import { decodeJsonb, encodeJsonb } from '@pgsid/runtime/internal/json-codec'
import { decodeMoney, encodeMoney } from '@pgsid/runtime/internal/money-codec'
import { decodeUuid, encodeUuid } from '@pgsid/runtime/internal/uuid-codec'
import { decodeCidr, decodeInet, encodeCidr, encodeInet } from '@pgsid/runtime/internal/network-codec'
import { decodeMacaddr, decodeMacaddr8, encodeMacaddr, encodeMacaddr8 } from '@pgsid/runtime/internal/macaddr-codec'
import { decodeBit, decodeVarbit, encodeBit, encodeVarbit } from '@pgsid/runtime/internal/bits-codec'
import { decodeTsquery, decodeTsvector, encodeTsquery, encodeTsvector } from '@pgsid/runtime/internal/text-search-codec'
import { decodeXml, encodeXml } from '@pgsid/runtime/internal/xml-codec'
import { decodePgLsn, decodeTid, encodePgLsn, encodeTid } from '@pgsid/runtime/internal/position-codec'
import { decodeChar, encodeChar } from '@pgsid/runtime/internal/char-codec'
import { decodePgSnapshot, decodeTxidSnapshot, encodePgSnapshot, encodeTxidSnapshot } from '@pgsid/runtime/internal/snapshot-codec'
import { decodeJsonpath, encodeJsonpath } from '@pgsid/runtime/internal/jsonpath-codec'
import { decodeRefcursor, encodeRefcursor } from '@pgsid/runtime/internal/refcursor-codec'
import { decodeInt2vector, decodeOidvector, encodeInt2vector, encodeOidvector } from '@pgsid/runtime/internal/vector-codec'
import { decodeRegclass, decodeRegcollation, decodeRegconfig, decodeRegdictionary, decodeRegnamespace, decodeRegoper, decodeRegoperator, decodeRegproc, decodeRegprocedure, decodeRegrole, decodeRegtype, encodeRegclass, encodeRegcollation, encodeRegconfig, encodeRegdictionary, encodeRegnamespace, encodeRegoper, encodeRegoperator, encodeRegproc, encodeRegprocedure, encodeRegrole, encodeRegtype } from '@pgsid/runtime/internal/oid-alias-codec'
import { decodeAclitem, encodeAclitem } from '@pgsid/runtime/internal/aclitem-codec'
import { serverEncoding } from '@pgsid/runtime/settings'
const encoding = serverEncoding('UTF8')
if (!encoding.ok) throw encoding.error
const utf8 = { serverEncoding: encoding.value }
type Codec =
  | { kind: 'scalar'; name: string }
  | { kind: 'enum'; type: string; labels: readonly string[] }
  | { kind: 'array'; element: Codec; delimiter: ',' | ';'; dimensions: readonly number[]; setting: string }
  | { kind: 'range' | 'multirange'; element: Codec; type: string; range: string; unchecked: boolean; collation: RangeReading['collation'] | null }
  | { kind: 'composite'; type: string; fields: readonly { name: string; text: boolean; codec: Codec }[] }
const scalarDecoders: Record<string, (value: string | null) => unknown> = { Bool: decodeBool, Int2: decodeInt2, Int4: decodeInt4, Oid: decodeOid, Xid: decodeXid, Cid: decodeCid, Int8: decodeInt8, Xid8: decodeXid8, Float: decodeFloat, Float4: decodeFloat4, Numeric: decodeNumeric, Text: decodeText, Bytea: decodeBytea, Json: decodeJson, Jsonb: decodeJsonb, Money: decodeMoney, Date: decodeDate, Timestamp: decodeTimestamp, Timestamptz: decodeTimestamptz, Time: decodeTime, Timetz: decodeTimetz, Interval: decodeInterval, Point: decodePoint, Line: decodeLine, Lseg: decodeLseg, Box: decodeBox, Path: decodePath, Polygon: decodePolygon, Circle: decodeCircle, Uuid: decodeUuid, Inet: decodeInet, Cidr: decodeCidr, Macaddr: decodeMacaddr, Macaddr8: decodeMacaddr8, Bit: decodeBit, Varbit: decodeVarbit, Tsvector: (value) => decodeTsvector(value, utf8), Tsquery: (value) => decodeTsquery(value, utf8), Xml: (value) => decodeXml(value, utf8), PgLsn: decodePgLsn, Tid: decodeTid, Char: decodeChar, PgSnapshot: decodePgSnapshot, TxidSnapshot: decodeTxidSnapshot, Jsonpath: (value) => decodeJsonpath(value, utf8), Refcursor: decodeRefcursor, Int2vector: decodeInt2vector, Oidvector: decodeOidvector, Regclass: decodeRegclass, Regcollation: decodeRegcollation, Regconfig: decodeRegconfig, Regdictionary: decodeRegdictionary, Regnamespace: decodeRegnamespace, Regoper: decodeRegoper, Regoperator: decodeRegoperator, Regproc: decodeRegproc, Regprocedure: decodeRegprocedure, Regrole: decodeRegrole, Regtype: decodeRegtype, Aclitem: (value) => decodeAclitem(value, utf8) }
const scalarEncoders: Record<string, (value: unknown, name: string) => string | null | { readonly refused: string }> = { Bool: encodeBool, Int2: encodeInt2, Int4: encodeInt4, Oid: encodeOid, Xid: encodeXid, Cid: encodeCid, Int8: encodeInt8, Xid8: encodeXid8, Float: encodeFloat, Float4: encodeFloat4, Numeric: encodeNumeric, Text: encodeText, Bytea: encodeBytea, Json: encodeJson, Jsonb: encodeJsonb, Money: encodeMoney, Date: encodeDate, Timestamp: encodeTimestamp, Timestamptz: encodeTimestamptz, Time: encodeTime, Timetz: encodeTimetz, Interval: encodeInterval, Point: encodePoint, Line: encodeLine, Lseg: encodeLseg, Box: encodeBox, Path: encodePath, Polygon: encodePolygon, Circle: encodeCircle, Uuid: encodeUuid, Inet: encodeInet, Cidr: encodeCidr, Macaddr: encodeMacaddr, Macaddr8: encodeMacaddr8, Bit: encodeBit, Varbit: encodeVarbit, Tsvector: encodeTsvector, Tsquery: encodeTsquery, Xml: encodeXml, PgLsn: encodePgLsn, Tid: encodeTid, Char: encodeChar, PgSnapshot: encodePgSnapshot, TxidSnapshot: encodeTxidSnapshot, Jsonpath: encodeJsonpath, Refcursor: encodeRefcursor, Int2vector: encodeInt2vector, Oidvector: encodeOidvector, Regclass: encodeRegclass, Regcollation: encodeRegcollation, Regconfig: encodeRegconfig, Regdictionary: encodeRegdictionary, Regnamespace: encodeRegnamespace, Regoper: encodeRegoper, Regoperator: encodeRegoperator, Regproc: encodeRegproc, Regprocedure: encodeRegprocedure, Regrole: encodeRegrole, Regtype: encodeRegtype, Aclitem: encodeAclitem }
export function publicDecoder(codec: Codec): (value: string | null) => unknown {
  if (codec.kind === 'scalar') return scalarDecoders[codec.name]!
  if (codec.kind === 'enum') return (value) => decodeEnum(value, codec.type, codec.labels)
  if (codec.kind === 'composite') {
    const fields = codec.fields.map((field) => field.codec.kind === 'composite'
      ? [field.name, publicDecoder(field.codec), printComposite] as const
      : [field.name, publicDecoder(field.codec)] as const)
    const reading = codec.fields.some((field) => field.text) ? { text: true, settings: utf8 } as const : undefined
    return (value) => decodeComposite(value, codec.type, fields, reading)
  }
  const element = publicDecoder(codec.element)
  const printing = codec.element.kind === 'composite' ? { print: printComposite } : {}
  if (codec.kind === 'array') {
    const { delimiter, dimensions, setting } = codec
    return (value) => decodeArray(value, 'element', element, dimensions, setting, { delimiter, eager: true, ...printing })
  }
  // A range written anew, not as it arrived, tells whether its parts are exactly the input.
  const { type, range, unchecked, collation } = codec
  const reading = { unchecked, session: true, ...printing, ...(collation ? { collation, settings: utf8 } : {}) }
  return codec.kind === 'range' ? (value) => decodeRange(value, type, element, reading) : (value) => decodeMultirange(value, type, range, element, reading)
}
export function publicEncoder(codec: Codec): (value: unknown, name: string) => string | null | { readonly refused: string } {
  if (codec.kind === 'scalar') return scalarEncoders[codec.name]!
  if (codec.kind === 'enum') return (value, name) => encodeEnum(value, codec.type, codec.labels, name)
  if (codec.kind === 'composite') {
    const fields = codec.fields.map((field) => publicEncoder(field.codec))
    return (value, name) => encodeComposite(value, codec.type, fields, name)
  }
  const element = publicEncoder(codec.element)
  if (codec.kind === 'array') {
    const { dimensions } = codec
    return (value, name) => encodeArray(value, element, dimensions, name)
  }
  return codec.kind === 'range' ? (value, name) => encodeRange(value, element, name) : (value, name) => encodeMultirange(value, element, name)
}
`

// The generated checks' results as this suite records and compares them: decided, with a value or
// the server's error code, or undecided, marked where the evaluator does not support the check;
// with the message where there is no value.
const normalized = (results: readonly { constraint: string; result: CheckResult }[]): Result[] =>
  results.map(({ constraint, result }) => ({
    constraint,
    ...(result.ok ? {} : { message: result.error.message }),
    result: result.ok
      ? { certain: true, value: result.value }
      : result.error.kind === 'sql'
        ? { certain: true, error: result.error.code }
        : result.error.kind === 'unsupported'
          ? { certain: false, unimplemented: true }
          : { certain: false },
  }))

// The Go evaluator's functions that make a value of its server's text, by its type.
const textPayloads: Readonly<Record<string, { readonly value: string; readonly null: string }>> = {
  'pg_catalog.inet': { value: 'MakeNetworkValue', null: 'NetworkNull' },
  'pg_catalog.cidr': { value: 'MakeCidrValue', null: 'NetworkNull' },
  'pg_catalog.macaddr': { value: 'MakeMacaddrValue', null: 'MacaddrNull' },
  'pg_catalog.macaddr8': { value: 'MakeMacaddr8Value', null: 'Macaddr8Null' },
  'pg_catalog."bit"': { value: 'BitFromLiteral', null: 'BitNull' },
  'pg_catalog.varbit': { value: 'BitFromLiteral', null: 'BitNull' },
}

describe('world CHECK INSERT parity', () => {
  let pg: PGlite
  let directory: string
  let catalog: CatalogSnapshot
  let executionContext: CheckExecutionContext
  let generated: Record<
    string,
    (row: Record<string, unknown>) => { owner: string; constraint: string; result: CheckResult }[]
  >
  const oracleCollation = ({ collation }: Pick<ColumnInfo, 'collation'>): string =>
    collation ? ` COLLATE ${quote(collation.schema)}.${quote(collation.name)}` : ''
  const inputs = new Map<string, Record<string, unknown>>()
  // Every case runs the evaluator entries, which Go is compared with and which take the
  // evaluator's own value of an input without an exact public value. A case whose every input has
  // one also runs the public CHECK API, compared with the server wherever it decides.
  const publicCases: string[] = []
  const internalCases = new Map<string, { reason: string; inputs: Record<string, string> }>()
  // Inputs whose public value reads back as another value, by case and column.
  const inexactInputs = new Map<string, { text: string; read: string | { code: string } }>()
  // Cases where the public CHECK API rejected a value decoded from the server's own output.
  const publicFailures = new Map<string, string>()
  // Constraints the public CHECK API leaves undecided where the evaluator entries decide.
  const publicDeferrals = new Map<string, string>()
  // Cases with an exact public value of every input where the entries Go is compared with take
  // the evaluator's value of some inputs anyway, and why.
  const entryOnlyInputs = new Map<string, string[]>()
  // Constraints whose public evaluation reads a column substituted in evaluator entries (e.g.
  // reg* OID aliases or money), so checkOrder hoists their read deferrals ahead of verdicts.
  const substitutedConstraints = new Map<string, ReadonlySet<string>>()
  // Each case's results from the public CHECK API and from the evaluator entries.
  const typescriptResults = new Map<string, Result[]>()
  const evaluatorResults = new Map<string, Result[]>()
  const goCases = new Map<string, GoCheckCase[]>()
  const coverage = new Map<
    string,
    {
      constraint: string
      definition: string
      true: number
      false: number
      null: number
      error: number
      unknown: number
      unimplemented: number
      postgres: { true: number; false: number; null: number; error: number }
    }
  >()
  const caseResults: {
    name: string
    schema: string
    relation: string
    database: { accepted: boolean; constraint?: string; sqlstate?: string }
    sql: string
    checks: (Result & { postgres: OracleOutcome })[]
  }[] = []
  let definite = 0
  let localRejections = 0
  let databaseRejections = 0
  let unknownComparisons = 0

  beforeAll(async () => {
    const started = performance.now()
    const phases: { phase: string; elapsedMs: number; rssBytes: number }[] = []
    await mkdir(reportDirectory, { recursive: true })
    const progress = async (phase: string) => {
      const step = {
        phase,
        elapsedMs: Math.round(performance.now() - started),
        rssBytes: process.memoryUsage().rss,
      }
      phases.push(step)
      console.info('CHECK world setup', step)
      await writeFile(
        join(reportDirectory, 'setup.json'),
        JSON.stringify({ directory, phases }, null, 2) + '\n',
      )
    }
    await progress('database-start')
    pg = await PGlite.create({ extensions: { plpgsql_check } })
    for (const oid of [...Object.keys(pg.parsers), ...Object.keys(pg.serializers)])
      serverText[oid] = (value) => value
    expect(
      (
        await pg.query(
          'SELECT datcollate,datctype FROM pg_database WHERE datname=current_database()',
        )
      ).rows,
    ).toEqual([{ datcollate: 'C', datctype: 'C.UTF-8' }])
    expect((await pg.query('SHOW server_encoding')).rows).toEqual([{ server_encoding: 'UTF8' }])
    expect((await pg.query('SHOW client_encoding')).rows).toEqual([{ client_encoding: 'UTF8' }])
    await pg.exec("SET TimeZone='UTC'; SET array_nulls=on")
    const powerCapture = await pg.exec(
      await readFile('tools/check-rust/xpath-power-context.sql', 'utf8'),
    )
    const xpathPowerOfTenBits = powerCapture
      .flatMap((result) => result.rows)
      .find((row) => 'xpathPowerOfTenBits' in row)!['xpathPowerOfTenBits'] as string[]
    expect(xpathPowerOfTenBits).toHaveLength(632)
    const moneyCapture = await pg.exec(await readFile('tools/check-rust/money-context.sql', 'utf8'))
    const moneyFractionDigits = moneyCapture.flatMap((result) => result.rows)[0]![
      'moneyFractionDigits'
    ] as number
    expect(
      Number.isInteger(moneyFractionDigits) &&
        moneyFractionDigits >= 0 &&
        moneyFractionDigits <= 10,
    ).toBe(true)
    const moneyLocale = moneyCapture.flatMap((result) => result.rows)[0]!['moneyLocale'] as 'C'
    expect(moneyLocale).toBe('C')
    const maxIdentifierBytes = (
      await pg.query<{ maxIdentifierBytes: number }>(
        await readFile('tools/check-rust/identifier-context.sql', 'utf8'),
      )
    ).rows[0]!.maxIdentifierBytes
    expect(Number.isInteger(maxIdentifierBytes) && maxIdentifierBytes >= 0).toBe(true)
    directory = await mkdtemp(join(tmpdir(), 'pgsid-world-checks-'))
    await pg.exec('CREATE EXTENSION plpgsql_check')
    for (const world of worlds) {
      await pg.exec(
        `CREATE SCHEMA ${quote(world.schema)}; SET search_path = ${quote(world.schema)}, public`,
      )
      for (const file of ['schema.sql', 'data.sql'])
        await checkOracles.load(
          pg,
          await readFile(join(worldsDirectory, world.name, file), 'utf8'),
          world.schema,
        )
    }
    await progress('catalog-snapshot')
    catalog = await snapshotCatalog(pg)
    expect(catalog.tables.filter((table) => table.schema === 'public')).toEqual([])
    expect(
      catalog.tables
        .filter((table) => table.name === 'reservations')
        .map((table) => table.schema)
        .sort(),
    ).toEqual(
      ['world_002_library', 'world_008_inventory_allocation'].filter((schema) =>
        worlds.some((world) => world.schema === schema),
      ),
    )
    const tables = catalog.tables.filter((table) =>
      cases.some((item) => item.schema === table.schema && item.relation === table.name),
    )
    for (const table of tables) expect(table.writeRewritesTree.beforeRow).toEqual([])
    await progress('typescript-generation')
    const byteaOutput = (
      await pg.query<{ mode: string }>("SELECT current_setting('bytea_output') mode")
    ).rows[0]!.mode
    if (byteaOutput !== 'hex' && byteaOutput !== 'escape')
      throw new Error('Unsupported oracle bytea output')
    const [dateFormat, dateOrder] = (
      await pg.query<{ value: string }>("SELECT current_setting('DateStyle') value")
    ).rows[0]!.value.split(', ')
    if (
      dateFormat !== 'ISO' &&
      dateFormat !== 'SQL' &&
      dateFormat !== 'Postgres' &&
      dateFormat !== 'German'
    )
      throw new Error('Unsupported oracle date format')
    if (dateOrder !== 'MDY' && dateOrder !== 'DMY' && dateOrder !== 'YMD')
      throw new Error('Unsupported oracle date order')
    const intervalStyle = (
      await pg.query<{ style: string }>("SELECT current_setting('IntervalStyle') style")
    ).rows[0]!.style
    if (
      intervalStyle !== 'postgres' &&
      intervalStyle !== 'postgres_verbose' &&
      intervalStyle !== 'sql_standard' &&
      intervalStyle !== 'iso_8601'
    )
      throw new Error('Unsupported oracle interval style')
    expect(
      (await pg.query<{ value: string }>("SELECT current_setting('timezone_abbreviations') value"))
        .rows[0]!.value,
    ).toBe('Default')
    expect(
      (
        await pg.query<{ contents: string }>(
          "SELECT pg_read_file('/pglite/share/postgresql/timezonesets/Default') contents",
        )
      ).rows[0]!.contents,
    ).toBe(await readFile('vendor/postgresql-timezone/Default', 'utf8'))
    const timeLocale = (
      await pg.query<{ value: string }>("SELECT current_setting('lc_time') value")
    ).rows[0]!.value
    expect(timeLocale).toBe('C')
    executionContext = {
      timeLocale: 'C',

      timeZoneAbbreviations: 'Default',
      timeZone: (await pg.query<{ value: string }>("SELECT current_setting('TimeZone') value"))
        .rows[0]!.value,
      intervalStyle,
      dateStyle: { format: dateFormat, order: dateOrder },
      byteaOutput,
      defaultCollation: 'C',
      defaultCtype: 'C.UTF-8',
      // Declared whichever worlds run, so a scoped run builds each world's checks as the whole run
      // does (013 and 049 read character classes too).
      regexCharacterProfile: await captureRegexCharacterProfile(pg),
      serverEncoding: 'UTF8',
      clientEncoding: 'UTF8',
      arrayNulls: true,
      nativeByteOrder: 'little',
      maxIdentifierBytes,
      trigonometry: 'fdlibm',
      mathLibrary: 'musl',
      identifierInput: { binaryPrefix: false, bareHexPrefix: true, longBits: 32 },
      extraFloatDigits: 1,
      moneyFractionDigits,
      moneyLocale,
      xpathRecursionLimit: 5000,
      xpathPowerOfTenBits,
    }
    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    await symlink(
      fileURLToPath(new URL('../../node_modules/', import.meta.url)),
      join(directory, 'node_modules'),
      'dir',
    )
    await writeGoModule(directory, 'worldchecks')
    await writeFile(
      join(directory, 'go.sum'),
      await readFile('tests/fixtures/codegen/project/go.sum', 'utf8'),
    )
    const write = async (files: readonly { path: string; content: string }[]) => {
      for (const { path, content } of files) {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, content)
      }
    }
    const config = parseConfigString(
      'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    typescript:\n      schema: { outDir: typescript }\n    go:\n      schema: { outDir: schema }\n',
    )
    const queryCatalog = await buildNullabilityCatalog(catalog, {
      searchPath: config.sql.searchPath,
    })
    const input: CodegenSchemaInput = {
      catalog,
      relations: await analyzeSchemaRelations(catalog, queryCatalog, {
        evaluate: createExpressionEvaluator(),
        materializedViews: config.sql.analysis.nullability.materializedViews,
      }),
      domains: analyzeSchemaDomains(catalog, queryCatalog),
    }
    const targets = createCodegenTargets(
      config,
      {},
      { baseDirectory: directory, catalog, checkCases: queryCatalog },
    )
    const renderSchema = (id: string) => {
      const target = targets.find((item) => item.id === id)! as CodegenTarget<GoEvaluatorUse>
      const rendered = target.renderSchema!(input)
      // Triggers of tables without cases are the only thing to warn of, beside what is left to the server.
      expect(
        rendered.diagnostics.filter(
          (item) =>
            !['check-before-trigger', 'unchecked-range-type', 'unchecked-domain'].includes(
              item.code,
            ),
        ),
      ).toEqual([])
      return { target, rendered }
    }
    const typescriptDirectory = join(directory, 'typescript')
    let checkSources: { schema: string; path: string; source: string }[] = []
    let goTarget: CodegenTarget<GoEvaluatorUse>
    let goUses: readonly GoEvaluatorUse[] | undefined
    {
      const tsSchema = renderSchema('typescript')
      const tsShared = tsSchema.rendered.shared?.length
        ? tsSchema.target.renderShared!(tsSchema.rendered.shared)
        : undefined
      if (tsShared) expect(tsShared.diagnostics).toEqual([])
      const typescript = [...tsSchema.rendered.artifacts, ...(tsShared?.artifacts ?? [])]
      await progress('go-generation')
      const go = renderSchema('go')
      goTarget = go.target
      goUses = go.rendered.shared
      await progress('typescript-source-write')
      await write(typescript)
      await write(go.rendered.artifacts)
      await declareGenerated(directory, executionContext)
      checkSources = [...new Set(tables.map((table) => table.schema))].map((schema) => {
        const path = join(typescriptDirectory, typescriptSchemaDirectory(schema), 'checks.ts')
        return { schema, path, source: readFileSync(path, 'utf8') }
      })
    }
    const substitutablePath = (path: string) => join(dirname(path), 'checks-substitutable.ts')
    const valuesDirectory = join(typescriptDirectory, 'values')
    await write([
      ...checkSources.map(({ path, source }) => ({
        path: substitutablePath(path),
        content: substitutableChecks(source),
      })),
      { path: join(valuesDirectory, 'public-values.ts'), content: publicValueSource },
      { path: join(valuesDirectory, 'evaluator-values.ts'), content: evaluatorValueSource },
    ])
    await progress('typescript-compile')
    await run('node_modules/.bin/tsc', [
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--rootDir',
      typescriptDirectory,
      '--outDir',
      join(directory, 'js'),
      join(valuesDirectory, 'public-values.ts'),
      join(valuesDirectory, 'evaluator-values.ts'),
      ...checkSources.flatMap(({ path }) => [path, substitutablePath(path)]),
    ]).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    await progress('typescript-load')
    const load = <T>(path: string): Promise<T> =>
      import(
        pathToFileURL(
          join(directory, 'js', relative(typescriptDirectory, path).replace(/\.ts$/u, '.js')),
        ).href
      )
    type Checks = Record<
      string,
      (row: Record<string, unknown>) => { owner: string; constraint: string; result: CheckResult }[]
    >
    generated = {}
    for (const { path } of checkSources)
      Object.assign(generated, evaluating(await load<Checks>(path)))
    for (const table of tables)
      expect(
        generated[`evaluate${typeName(table.schema + '_' + table.name)}Checks`],
        `${table.schema}.${table.name}`,
      ).toBeTypeOf('function')
    const publicValues = await load<{
      publicDecoder(codec: TypescriptCodec): (value: string | null) => unknown
      publicEncoder(
        codec: TypescriptCodec,
      ): (value: unknown, name: string) => string | null | { readonly refused: string }
    }>(join(valuesDirectory, 'public-values.ts'))
    // The same checks with each evaluator entry call open to substituted inputs.
    const substitutable = new Map<
      string,
      Checks & {
        setCheckWorldSubstitute(
          substitute:
            ((owner: string, constraint: string, args: unknown[]) => unknown[]) | undefined,
          supplied?: readonly string[],
        ): void
      }
    >()
    for (const { schema, path } of checkSources)
      substitutable.set(schema, evaluating(await load(substitutablePath(path))))
    const entryInputs = new Map(checkSources.flatMap(({ source }) => [...checkEntryInputs(source)]))
    // The columns whose public value the generated converter reads as undecided, as the generator
    // records them.
    const undecidedColumns = new Set(
      checkSources.flatMap(({ schema }) =>
        renderTypescriptSchemaChecks(schema, catalog, config).undecidedColumns.map(
          ({ owner, column }) => `${owner}\0${column}`,
        ),
      ),
    )
    checkSources = []
    const runtime = await load<
      EvaluatorFunctions<'checkruntime/runtime.js'> & EvaluatorFunctions<'pg_catalog/operations.js'>
    >(join(valuesDirectory, 'evaluator-values.ts'))
    const nullness = entryNullness(runtime)
    // Each column type's binary output function, which shows bits its text may not.
    const sendFunctions = new Map<string, ((value: string) => string) | null>()
    const NULL = { kind: 'Null' }
    // A captured array leaves its NULL bitmap open, as the Go fixture does.
    type BitmapArray = { elements: unknown[]; nullBitmap?: unknown }
    const withNullBitmap = <T extends BitmapArray>(payload: T): T & OwnedArrayInputPayload =>
      ({
        ...payload,
        nullBitmap: payload.nullBitmap ?? { kind: 'Unknown' },
        elements: payload.elements.map((cell) =>
          (cell as { kind: string }).kind === 'Array'
            ? { kind: 'Array', value: withNullBitmap((cell as { value: BitmapArray }).value) }
            : cell,
        ),
      }) as unknown as T & OwnedArrayInputPayload
    let inputWorld: string | undefined
    for (const item of cases) {
      if (item.schema !== inputWorld) {
        inputWorld = item.schema
        await progress('row-inputs:' + inputWorld)
      }
      const table = tables.find(
        (table) => table.schema === item.schema && table.name === item.relation,
      )!
      const expressions = table.columns
        .filter((column) => column.generated === 'none')
        .map((column) => {
          const value = item.values.get(column.name)
          if (!value && column.hasDefault)
            throw new Error(`${item.name}: omitted default needs row materialization`)
          return `CAST(${value ? deparseWorldSql(value) : 'NULL'} AS ${column.typeName})${oracleCollation(column)} AS ${quote(column.name)}`
        })
      await pg.exec(`SET search_path = ${quote(item.schema)}, public`)
      const row = (await pg.query<Record<string, unknown>>(`SELECT ${expressions.join(',')}`))
        .rows[0]!
      inputs.set(item.name, row)
      const dateColumns = table.columns
        .filter((column) => catalogDateType(column.typeName, column.typeOid, catalog.domains))
        .map((column) => column.name)
      const timestampColumns = table.columns
        .filter(
          (column) =>
            catalogTemporalType(column.typeName, column.typeOid, catalog.domains) ===
            'pg_catalog."timestamp"',
        )
        .map((column) => column.name)
      const timestamptzColumns = table.columns
        .filter(
          (column) =>
            catalogTemporalType(column.typeName, column.typeOid, catalog.domains) ===
            'pg_catalog.timestamptz',
        )
        .map((column) => column.name)
      const numericColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogNumericType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const uuidColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogUuidType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const textPayloadColumns = Object.fromEntries(
        table.columns.flatMap((column) => {
          const type = catalogBaseScalarType(column.typeName, column.typeOid, catalog.domains)
          const functions = column.generated === 'none' && type && textPayloads[type]
          return functions ? [[column.name, functions] as const] : []
        }),
      )
      const floatColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogFloatType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const clockColumns = (type: string) =>
        table.columns
          .filter(
            (column) =>
              column.generated === 'none' &&
              catalogTemporalType(column.typeName, column.typeOid, catalog.domains) === type,
          )
          .map((column) => column.name)
      const timeColumns = clockColumns('pg_catalog."time"')
      const timetzColumns = clockColumns('pg_catalog.timetz')
      const intervalColumns = clockColumns('pg_catalog."interval"')
      const pointColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogPointType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const lineColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogLineType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const lsegColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogLsegType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const xidColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogXidType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const cidColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogCidType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const internalCharColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogInternalCharType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const tidColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogTidType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const pgLsnColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogPgLsnType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const xid8Columns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogXid8Type(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const arrayColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogArrayType(
              column.typeName,
              column.typeOid,
              catalog.domains,
              catalog.enums,
              catalog.rangeTypes,
              undefined,
              catalog.compositeTypeGraph,
            ) !== null,
        )
        .map((column) => column.name)
      const vectorColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogVectorType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const multirangeColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogMultirangeType(
              column.typeName,
              column.typeOid,
              catalog.domains,
              catalog.rangeTypes,
            ) !== null,
        )
        .map((column) => column.name)
      const compositeColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogCompositeType(
              column.typeName,
              catalog.compositeTypeGraph,
              catalog.rangeTypes,
            ) !== null,
        )
        .map((column) => column.name)
      const rangeColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogRangeType(
              column.typeName,
              column.typeOid,
              catalog.domains,
              catalog.rangeTypes,
            ) !== null,
        )
        .map((column) => column.name)
      const jsonpathColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogJsonpathType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const xmlColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogXmlType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const jsonbColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogJsonbType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const jsonColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogJsonType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const snapshotColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogSnapshotType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const oidColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogOidType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const moneyColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogMoneyType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const polygonColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogPolygonType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const pathColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogPathType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const circleColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogCircleType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const boxColumns = table.columns
        .filter(
          (column) =>
            column.generated === 'none' &&
            catalogBoxType(column.typeName, column.typeOid, catalog.domains),
        )
        .map((column) => column.name)
      const geometricColumns = [
        ...pointColumns,
        ...lineColumns,
        ...lsegColumns,
        ...boxColumns,
        ...pathColumns,
        ...polygonColumns,
        ...circleColumns,
      ]
      const goRow = { ...row }
      // The evaluator's own value of each input the generated code converts from a payload.
      const internalRow: Record<string, unknown> = {}
      for (const [family, names] of [
        ['time', timeColumns],
        ['timetz', timetzColumns],
        ['interval', intervalColumns],
      ] as const) {
        for (const name of names) {
          const hex = (
            await pg.query<{ binary: string | null }>(
              `SELECT encode(${family}_send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
            )
          ).rows[0]!.binary
          let payload:
            | bigint
            | { time: bigint; zone: number }
            | { time: bigint; months: number; days: number }
            | null = null
          if (hex !== null) {
            const bytes = Buffer.from(hex, 'hex')
            const time = bytes.readBigInt64BE()
            payload =
              family === 'time'
                ? time
                : family === 'timetz'
                  ? { time, zone: bytes.readInt32BE(8) }
                  : { time, days: bytes.readInt32BE(8), months: bytes.readInt32BE(12) }
          }
          goRow[name] = payload
          internalRow[name] =
            payload === null
              ? NULL
              : typeof payload === 'bigint'
                ? runtime.makeTimeValue(payload)
                : 'zone' in payload
                  ? runtime.makeTimetzValue(payload.time, payload.zone)
                  : runtime.makeIntervalValue(payload.months, payload.days, payload.time)
        }
      }
      for (const name of xidColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(xidsend(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload = bytes === null ? null : BigInt(bytes.readUInt32BE())
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makeXidValue(payload)
      }
      for (const name of cidColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(cidsend(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload = bytes === null ? null : BigInt(bytes.readUInt32BE())
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makeCidValue(payload)
      }
      for (const name of internalCharColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(charsend(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload = bytes === null ? null : bytes.readUInt8(0)
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makeInternalCharValue(payload)
      }
      for (const name of tidColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(tidsend(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload = bytes === null ? null : bytes.readUIntBE(0, 6)
        goRow[name] = payload === null ? null : BigInt(payload)
        internalRow[name] = payload === null ? NULL : runtime.makeTidValue(BigInt(payload))
      }
      for (const name of pgLsnColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(pg_lsn_send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload = bytes === null ? null : bytes.readBigInt64BE()
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makePgLsnBits(payload)
      }
      for (const name of xid8Columns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(xid8send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload = bytes === null ? null : bytes.readBigInt64BE()
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makeXid8Bits(payload)
      }
      for (const name of vectorColumns) {
        const column = table.columns.find((column) => column.name === name)!
        const oid =
          catalogVectorType(column.typeName, column.typeOid, catalog.domains) ===
          'pg_catalog.oidvector'
        const wire = (
          await pg.query<{ wire: string | null }>(
            `SELECT encode(${oid ? 'oid' : 'int2'}vectorsend(${quote(name)}),'hex') wire FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.wire
        const value = decodeCatalogVector(wire, oid)
        goRow[name] = value.kind === 'Null' ? null : value
        internalRow[name] = value.kind === 'Null' ? NULL : runtime.makeArrayValue(value.value)
      }
      for (const name of arrayColumns) {
        const column = table.columns.find((column) => column.name === name)!
        const type = catalogArrayType(
          column.typeName,
          column.typeOid,
          catalog.domains,
          catalog.enums,
          catalog.rangeTypes,
          undefined,
          catalog.compositeTypeGraph,
        )!
        if (compositeContainerProfile(type.slice(6))) {
          const payload = await readCompositeArrayFixture(
            pg,
            `SELECT ${expressions.join(',')}`,
            name,
            type.slice(6),
          )
          goRow[name] = payload === null ? null : { value: payload }
          internalRow[name] =
            payload === null ? NULL : runtime.makeArrayValue(arrayTypescriptInput(payload, runtime))
          continue
        }
        const profiles: Record<string, { kind: string; family: number }> = {
          'pg_catalog.int2': { kind: 'Int2', family: 1 },
          'pg_catalog.int4': { kind: 'Int4', family: 2 },
          'pg_catalog.int8': { kind: 'Int8', family: 3 },
          'pg_catalog.text': { kind: 'Text', family: 8 },
          'pg_catalog."varchar"': { kind: 'Text', family: 8 },
          'pg_catalog.bool': { kind: 'Bool', family: 9 },
          'pg_catalog."numeric"': { kind: 'Numeric', family: 10 },
          'pg_catalog."json"': { kind: 'Json', family: 11 },
          'pg_catalog.jsonb': { kind: 'Jsonb', family: 12 },
          'pg_catalog.xml': { kind: 'Xml', family: 45 },
          'pg_catalog.float4': { kind: 'Float4', family: 19 },
          'pg_catalog.float8': { kind: 'Float8', family: 20 },
        }

        type CapturedArray = {
          dimensions: string | null
          elements: (string | null | CapturedArray | CapturedRange | CapturedMultirange)[]
        }
        type CapturedRange = Omit<RangeInputPayload, 'bounds'> & {
          carrier: string
          bounds: (string | null | CapturedArray)[]
        }
        type CapturedMultirange = {
          typeName: string
          rangeType: string
          elementType: string
          elementKind: number
          ranges: CapturedRange[]
        }
        const profileFor = (arrayType: string) => {
          const elementType = arrayLikeElementType(arrayType)!
          const baseElementType = arrayElementBaseType(elementType)
          const definition = catalog.enums.find((item) => enumType(item) === baseElementType)
          const profile = isArrayLikeType(baseElementType)
            ? { kind: 'Array', family: 41 }
            : definition
              ? { kind: 'Enum', family: 6 }
              : isMultirangeType(baseElementType)
                ? { kind: 'Multirange', family: 43 }
                : isRangeType(baseElementType)
                  ? { kind: 'Range', family: 42 }
                  : profiles[baseElementType]
          if (!profile) throw new Error('Missing array INSERT fixture conversion: ' + elementType)
          return { elementType, baseElementType, definition, profile }
        }
        const captureSql = (value: string, arrayType: string, depth: number): string => {
          const { baseElementType, profile } = profileFor(arrayType)
          const alias = 'array_cell_' + depth
          const multirange = multirangeTypeProfile(baseElementType)
          const range = rangeTypeProfile(baseElementType) ?? multirange
          const rangeCell = multirange ? alias + '_member' : alias
          const captureBound = (value: string) =>
            range!.elementType.startsWith('array:')
              ? captureSql(value, range!.elementType, depth + 1)
              : rangeContainerKind(range!.elementType)
                ? `${value}::text`
                : rangeBoundProjection(value, range!.elementType)
          const rangeValue = range
            ? `json_build_object('typeName','${range.identity}','elementType','${range.subtype}','elementKind',${arrayElementFamily(range.elementType)},'carrier','${range.elementType}','empty',isempty(${rangeCell}),'lowerInclusive',lower_inc(${rangeCell}),'upperInclusive',upper_inc(${rangeCell}),'bounds',CASE WHEN isempty(${rangeCell}) THEN '[]'::json ELSE json_build_array(${captureBound(`lower(${rangeCell})`)},${captureBound(`upper(${rangeCell})`)}) END)`
            : ''
          const multirangeValue = multirange
            ? `json_build_object('typeName','${multirange.multirange}','rangeType','${multirange.identity}','elementType','${multirange.subtype}','elementKind',${arrayElementFamily(multirange.elementType)},'ranges',COALESCE((SELECT json_agg(${rangeValue} ORDER BY position) FROM unnest(${alias}) WITH ORDINALITY AS members(${rangeCell},position)),'[]'::json))`
            : ''
          const scalar = isCatalogVectorType(baseElementType)
            ? `encode(${baseElementType === 'pg_catalog.oidvector' ? 'oid' : 'int2'}vectorsend(${alias}),'hex')`
            : profile.kind === 'Array'
              ? captureSql(alias, baseElementType, depth + 1)
              : profile.kind === 'Multirange'
                ? `CASE WHEN ${alias} IS NULL THEN NULL ELSE ${multirangeValue} END`
                : profile.kind === 'Range'
                  ? `CASE WHEN ${alias} IS NULL THEN NULL ELSE ${rangeValue} END`
                  : profile.kind === 'Float4' || profile.kind === 'Float8'
                    ? `encode(float${profile.kind === 'Float4' ? 4 : 8}send(${alias}),'hex')`
                    : `${alias}::text`
          return `CASE WHEN (${value}) IS NULL THEN NULL ELSE json_build_object('dimensions',array_dims(${value}),'elements',COALESCE((SELECT json_agg(${scalar}) FROM unnest(${value}) ${alias}),'[]'::json)) END`
        }
        const captured = (
          await pg.query<{ value: CapturedArray | null }>(
            `SELECT ${captureSql(quote(name), type, 0)} AS value FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.value
        if (captured === null) {
          goRow[name] = null
          internalRow[name] = NULL
          continue
        }
        const nestedBounds = new Map<string, Awaited<ReturnType<typeof readRangeBoundCell>>>()
        const collectNestedBounds = async (value: unknown): Promise<void> => {
          if (!value || typeof value !== 'object') return
          if (
            'carrier' in value &&
            typeof value.carrier === 'string' &&
            'bounds' in value &&
            Array.isArray(value.bounds)
          ) {
            const kind = rangeContainerKind(value.carrier)
            if (kind === 42 || kind === 43)
              for (const bound of value.bounds) {
                if (typeof bound === 'string')
                  nestedBounds.set(
                    value.carrier + '\0' + bound,
                    await readRangeBoundCell(pg, value.carrier, bound),
                  )
              }
          }
          for (const child of Object.values(value)) {
            if (Array.isArray(child)) for (const item of child) await collectNestedBounds(item)
            else await collectNestedBounds(child)
          }
        }
        await collectNestedBounds(captured)
        const rangeDefinition = (carrier: string, identity: string) => {
          if (rangeContainerKind(carrier)) {
            const profile = rangeTypeProfile(
              catalogRangeType(identity, undefined, catalog.domains, catalog.rangeTypes)!,
            )!
            return {
              boundProfile: {
                nodes: rangeBoundProfiles(profile)!.map((node) => supportUnder(node, utf8C)),
              },
            }
          }
          const definition = catalog.enums.find((item) => enumType(item) === carrier)
          return definition
            ? { enumLabels: definition.values.join('\0'), enumCount: definition.values.length }
            : {}
        }
        const rangeCell = (carrier: string, bound: string | null | CapturedArray) => {
          if (
            typeof bound === 'string' &&
            (rangeContainerKind(carrier) === 42 || rangeContainerKind(carrier) === 43)
          )
            return nestedBounds.get(carrier + '\0' + bound)!
          if (carrier.startsWith('array:') && bound !== null) {
            const payload = convert(bound as CapturedArray, carrier, true).value
            return {
              kind: 'Array',
              value: {
                ...payload,
                nullBitmap: {
                  kind: 'Value',
                  value: payload.elements.some(
                    (cell) => (cell as { kind: string }).kind === 'Null',
                  ),
                },
              },
            }
          }
          if (bound !== null && typeof bound !== 'string')
            throw new Error('Expected scalar range fixture bound')
          if (carrier.startsWith('enum:') && bound !== null) {
            const definition = catalog.enums.find((item) => enumType(item) === carrier)!
            return {
              kind: 'Enum',
              value: { ordinal: definition.values.indexOf(bound), labelOid: 0n },
            }
          }
          return carrier === 'pg_catalog.jsonb' && bound !== null
            ? runtime.arrayElementFromJsonb(runtime.makeJsonbValue(bound))
            : rangeBoundCell(carrier, bound)
        }
        const convert = (
          raw: CapturedArray,
          arrayType: string,
          portable: boolean,
        ): {
          kind: 'Value'
          value: {
            elementType: string
            elementKind: number
            dimensions: { lower: number; length: number }[]
            elements: unknown[]
          }
        } => {
          const { elementType, baseElementType, definition, profile } = profileFor(arrayType)
          const dimensions = Array.from(
            (raw.dimensions ?? '').matchAll(/\[(-?\d+):(-?\d+)\]/gu),
          ).map((match) => ({
            lower: Number(match[1]),
            length: Number(match[2]) - Number(match[1]) + 1,
          }))
          const elements = raw.elements.map((value) => {
            if (value === null) return { kind: 'Null' }
            if (isCatalogVectorType(baseElementType)) {
              const vector = decodeCatalogVector(
                value as string,
                baseElementType === 'pg_catalog.oidvector',
              )
              if (vector.kind !== 'Value') throw Error('Non-NULL vector array cell became NULL')
              return { kind: 'Array', value: vector.value }
            }
            if (profile.kind === 'Array')
              return {
                kind: 'Array',
                value: convert(value as CapturedArray, baseElementType, portable).value,
              }
            if (profile.kind === 'Multirange') {
              const payload = value as CapturedMultirange
              return {
                kind: 'Multirange',
                value: {
                  ...payload,
                  ranges: payload.ranges.map((span) => ({
                    kind: 'Value',
                    value: {
                      ...span,
                      ...rangeDefinition(span.carrier, span.typeName),
                      bounds: span.bounds.map((bound) => rangeCell(span.carrier, bound)),
                    },
                  })),
                },
              }
            }
            if (profile.kind === 'Range') {
              const payload = value as CapturedRange
              return {
                kind: 'Range',
                value: {
                  ...payload,
                  ...rangeDefinition(payload.carrier, payload.typeName),
                  bounds: payload.bounds.map((bound) => rangeCell(payload.carrier, bound)),
                },
              }
            }
            const text = value as string
            const payload =
              profile.kind === 'Int4' || profile.kind === 'Int2'
                ? Number(text)
                : profile.kind === 'Int8'
                  ? BigInt(text)
                  : profile.kind === 'Float4'
                    ? Buffer.from(text, 'hex').readInt32BE()
                    : profile.kind === 'Float8'
                      ? Buffer.from(text, 'hex').readBigInt64BE()
                      : profile.kind === 'Enum'
                        ? definition!.values.indexOf(text)
                        : profile.kind === 'Bool'
                          ? text === 'true'
                          : text
            if (portable && profile.kind === 'Enum')
              return runtime.arrayElementFromEnum(runtime.makeEnumValue(payload as number))
            if (portable && profile.kind === 'Numeric')
              return runtime.arrayElementFromNumeric(runtime.makeNumericValue(payload as string))
            if (portable && profile.kind === 'Json')
              return runtime.arrayElementFromJson(runtime.makeJsonValue(payload as string))
            if (portable && profile.kind === 'Jsonb')
              return runtime.arrayElementFromJsonb(runtime.makeJsonbValue(payload as string))
            return { kind: profile.kind, value: payload }
          })
          return {
            kind: 'Value',
            value: {
              elementType: arrayElementIdentity(elementType),
              elementKind: profile.family,
              dimensions,
              elements,
            },
          }
        }
        goRow[name] = convert(captured, type, false)
        internalRow[name] = runtime.makeArrayValue(
          arrayTypescriptInput(withNullBitmap(convert(captured, type, true).value), runtime),
        )
      }
      for (const name of xmlColumns) {
        const encoded = (
          await pg.query<{ source: string | null }>(
            `SELECT encode(convert_to(${quote(name)}::text,'UTF8'),'hex') AS source FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.source
        const source = encoded === null ? null : Buffer.from(encoded, 'hex').toString('utf8')
        goRow[name] = source
        internalRow[name] = source === null ? NULL : runtime.makeXmlValue(source)
      }
      for (const name of jsonpathColumns) {
        const source = (
          await pg.query<{ source: string | null }>(
            `SELECT ${quote(name)}::text AS source FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.source
        goRow[name] = source
        internalRow[name] =
          source === null ? NULL : runtime.jsonpathFromStoredText(runtime.makeTextValue(source))
      }
      for (const name of jsonbColumns) {
        const source = (
          await pg.query<{ source: string | null }>(
            `SELECT ${quote(name)}::text AS source FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.source
        goRow[name] = source
        internalRow[name] = source === null ? NULL : runtime.makeJsonbValue(source)
      }
      for (const name of jsonColumns) {
        const source = (
          await pg.query<{ source: string | null }>(
            `SELECT ${quote(name)}::text AS source FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.source
        goRow[name] = source
        internalRow[name] = source === null ? NULL : runtime.makeJsonValue(source)
      }
      for (const name of snapshotColumns) {
        const column = table.columns.find((column) => column.name === name)!
        const type = catalogSnapshotType(column.typeName, column.typeOid, catalog.domains)!
        const send = type.slice('pg_catalog.'.length) + '_send'
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(pg_catalog.${send}(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        let payload: { xmin: bigint; xmax: bigint; xip: { bits: bigint }[] } | null = null
        if (bytes) {
          expect(bytes.length).toBeGreaterThanOrEqual(20)
          const count = bytes.readUInt32BE(0)
          expect(count).toBeLessThanOrEqual(134217724)
          expect(bytes.length).toBe(20 + count * 8)
          payload = {
            xmin: bytes.readBigInt64BE(4),
            xmax: bytes.readBigInt64BE(12),
            xip: Array.from({ length: count }, (_, i) => ({
              bits: bytes.readBigInt64BE(20 + i * 8),
            })),
          }
        }
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makeSnapshotValue(payload)
      }
      for (const name of oidColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(oidsend(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload = bytes === null ? null : BigInt(bytes.readUInt32BE())
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makeOidValue(payload)
      }
      for (const name of moneyColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(cash_send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload = bytes === null ? null : bytes.readBigInt64BE()
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makeMoneyValue(payload)
      }
      for (const name of polygonColumns) {
        const selected = (
          await pg.query<{ binary: string | null; bounds: string | null }>(
            `SELECT encode(poly_send(${quote(name)}),'hex') binary,encode(box_send(box(${quote(name)})),'hex') bounds FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!
        let payload: {
          points: { x: bigint; y: bigint }[]
          bounds: { highX: bigint; highY: bigint; lowX: bigint; lowY: bigint }
        } | null = null
        if (selected.binary !== null) {
          const bytes = Buffer.from(selected.binary, 'hex'),
            bounds = Buffer.from(selected.bounds!, 'hex'),
            points: { x: bigint; y: bigint }[] = []
          expect(bytes.length).toBe(4 + bytes.readInt32BE() * 16)
          expect(bounds.length).toBe(32)
          for (let offset = 4; offset < bytes.length; offset += 16)
            points.push({ x: bytes.readBigInt64BE(offset), y: bytes.readBigInt64BE(offset + 8) })
          payload = {
            points,
            bounds: {
              highX: bounds.readBigInt64BE(),
              highY: bounds.readBigInt64BE(8),
              lowX: bounds.readBigInt64BE(16),
              lowY: bounds.readBigInt64BE(24),
            },
          }
        }
        goRow[name] = payload
        internalRow[name] =
          payload === null
            ? NULL
            : runtime.makePolygonValue({
                points: payload.points.map((point) => ({ ...point, wireKnown: true })),
                bounds: runtime.makeBoxBits(
                  payload.bounds.highX,
                  payload.bounds.highY,
                  payload.bounds.lowX,
                  payload.bounds.lowY,
                ),
              })
      }
      for (const name of multirangeColumns) {
        const column = table.columns.find((column) => column.name === name)!
        const type = catalogMultirangeType(
          column.typeName,
          column.typeOid,
          catalog.domains,
          catalog.rangeTypes,
        )!
        const text = (
          await pg.query<{ value: string | null }>(
            `SELECT ${quote(name)}::text value FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.value
        const payload = await readMultirangeFixture(pg, type, text)
        goRow[name] = payload
        internalRow[name] =
          payload === null
            ? NULL
            : runtime.makeCoercedMultirangeValue(multirangeTypescriptInput(payload, runtime))
      }
      for (const name of compositeColumns) {
        const column = table.columns.find((column) => column.name === name)!
        const type = catalogCompositeType(
          column.typeName,
          catalog.compositeTypeGraph,
          catalog.rangeTypes,
        )!
        const payload = await readCompositeFixture(
          pg,
          `SELECT ${expressions.join(',')}`,
          name,
          type,
        )
        goRow[name] = payload
        internalRow[name] =
          payload === null
            ? NULL
            : runtime.makeCompositeValue(compositeTypescriptInput(payload, runtime))
      }
      for (const name of rangeColumns) {
        const column = table.columns.find((column) => column.name === name)!
        const type = catalogRangeType(
          column.typeName,
          column.typeOid,
          catalog.domains,
          catalog.rangeTypes,
        )!
        const payload = await readRangeFixture(pg, `SELECT ${expressions.join(',')}`, name, type)
        goRow[name] = payload
        internalRow[name] =
          payload === null
            ? NULL
            : runtime.makeCoercedRangeValue(rangeTypescriptInput(payload, runtime))
      }
      for (const name of pathColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(path_send(${quote(name)}),'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        let payload: { closed: boolean; points: { x: bigint; y: bigint }[] } | null = null
        if (hex !== null) {
          const bytes = Buffer.from(hex, 'hex'),
            points: { x: bigint; y: bigint }[] = []
          for (let offset = 5; offset < bytes.length; offset += 16)
            points.push({ x: bytes.readBigInt64BE(offset), y: bytes.readBigInt64BE(offset + 8) })
          payload = { closed: bytes[0] === 1, points }
        }
        goRow[name] = payload
        internalRow[name] =
          payload === null
            ? NULL
            : runtime.makePathValue({
                closed: payload.closed,
                points: payload.points.map((point) => ({ ...point, wireKnown: true })),
              })
      }
      for (const name of circleColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(circle_send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload =
          bytes === null
            ? null
            : {
                x: bytes.readBigInt64BE(),
                y: bytes.readBigInt64BE(8),
                radius: bytes.readBigInt64BE(16),
              }
        goRow[name] = payload
        internalRow[name] =
          payload === null ? NULL : runtime.makeCircleBits(payload.x, payload.y, payload.radius)
      }
      for (const name of boxColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(box_send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload =
          bytes === null
            ? null
            : {
                highX: bytes.readBigInt64BE(),
                highY: bytes.readBigInt64BE(8),
                lowX: bytes.readBigInt64BE(16),
                lowY: bytes.readBigInt64BE(24),
              }
        goRow[name] = payload
        internalRow[name] =
          payload === null
            ? NULL
            : runtime.makeBoxBits(payload.highX, payload.highY, payload.lowX, payload.lowY)
      }
      for (const name of lsegColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(lseg_send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload =
          bytes === null
            ? null
            : {
                x1: bytes.readBigInt64BE(),
                y1: bytes.readBigInt64BE(8),
                x2: bytes.readBigInt64BE(16),
                y2: bytes.readBigInt64BE(24),
              }
        goRow[name] = payload
        internalRow[name] =
          payload === null
            ? NULL
            : runtime.makeLsegBits(payload.x1, payload.y1, payload.x2, payload.y2)
      }
      for (const name of lineColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(line_send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload =
          bytes === null
            ? null
            : { a: bytes.readBigInt64BE(), b: bytes.readBigInt64BE(8), c: bytes.readBigInt64BE(16) }
        goRow[name] = payload
        internalRow[name] =
          payload === null ? NULL : runtime.makeStoredLineBits(payload.a, payload.b, payload.c)
      }
      for (const name of pointColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(point_send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bytes = hex === null ? null : Buffer.from(hex, 'hex')
        const payload =
          bytes === null ? null : { x: bytes.readBigInt64BE(), y: bytes.readBigInt64BE(8) }
        goRow[name] = payload
        internalRow[name] = payload === null ? NULL : runtime.makePointBits(payload.x, payload.y)
      }
      for (const name of floatColumns) {
        const column = table.columns.find((column) => column.name === name)!
        const single =
          catalogFloatType(column.typeName, column.typeOid, catalog.domains) === 'pg_catalog.float4'
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(float${single ? 4 : 8}send(${quote(name)}), 'hex') binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const bits =
          hex === null
            ? null
            : single
              ? Buffer.from(hex, 'hex').readInt32BE()
              : Buffer.from(hex, 'hex').readBigInt64BE()
        goRow[name] = bits === null ? null : { bits, single }
        internalRow[name] =
          bits === null
            ? NULL
            : single
              ? runtime.makeFloat4Bits(Number(bits))
              : runtime.makeFloat8Bits(BigInt(bits))
      }
      for (const name of numericColumns) {
        const value = (
          await pg.query<{ value: string | null }>(
            `SELECT ${quote(name)}::text AS value FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.value
        goRow[name] = value
        internalRow[name] = value === null ? NULL : runtime.makeNumericValue(value)
      }
      for (const name of dateColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(date_send(${quote(name)}), 'hex') AS binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const days = hex === null ? null : Buffer.from(hex, 'hex').readInt32BE()
        goRow[name] = days
        internalRow[name] = days === null ? NULL : runtime.makeStoredDateValue(days)
      }
      for (const name of timestampColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(timestamp_send(${quote(name)}), 'hex') AS binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const micros = hex === null ? null : Buffer.from(hex, 'hex').readBigInt64BE()
        goRow[name] = micros
        internalRow[name] = micros === null ? NULL : runtime.makeStoredTimestampValue(micros)
      }
      for (const name of timestamptzColumns) {
        const hex = (
          await pg.query<{ binary: string | null }>(
            `SELECT encode(timestamptz_send(${quote(name)}), 'hex') AS binary FROM (SELECT ${expressions.join(',')}) candidate`,
          )
        ).rows[0]!.binary
        const micros = hex === null ? null : Buffer.from(hex, 'hex').readBigInt64BE()
        goRow[name] = micros
        internalRow[name] = micros === null ? NULL : runtime.makeStoredTimestamptzValue(micros)
      }
      // Each input as a generated query reads it: the server's output text, unparsed.
      const inputColumns = table.columns.filter((column) => column.generated === 'none')
      const texts = (
        await pg.query<Record<string, string | null>>(`SELECT ${expressions.join(',')}`, [], {
          parsers: serverText,
        })
      ).rows[0]!
      const publicRow: Record<string, unknown> = {}
      // The inputs without an exact public value, and why.
      const withoutPublicValue = new Map<string, string>()
      for (const column of inputColumns) {
        const codec = typescriptCodec(column.typeName, catalog)
        const text = texts[column.name]!
        let value: unknown
        try {
          value = publicValues.publicDecoder(codec)(text)
        } catch (error) {
          const message = (error as Error).message
          withoutPublicValue.set(
            column.name,
            /array of \d+ dimensions/u.test(message)
              ? 'array of more dimensions than declared'
              : `server output the public decoder rejects: ${message}`,
          )
          continue
        }
        if (text !== null) {
          // The value as a query sends it, read by the parameter's own type: exact when the server
          // prints it and sends it as it does the stored value. A polygon also keeps the bounding
          // box it was built with, which neither form carries.
          let send = sendFunctions.get(column.typeName)
          if (send === undefined) {
            // A domain's value goes to its base type's send function as that base type, and a
            // value whose send function takes a type of its own, as refcursor's textsend takes
            // text, is cast to that type.
            const found = (
              await pg.query<{ send: string; argument: string }>(
                `WITH RECURSIVE chain AS (
                  SELECT oid, typtype, typbasetype FROM pg_catalog.pg_type WHERE oid = $1::regtype
                  UNION ALL
                  SELECT t.oid, t.typtype, t.typbasetype
                  FROM pg_catalog.pg_type t JOIN chain c ON t.oid = c.typbasetype
                  WHERE c.typtype = 'd'
                )
                SELECT p.oid::regproc::text AS send,
                  format_type(CASE WHEN a.typtype = 'p' THEN b.oid ELSE a.oid END, NULL) AS argument
                FROM chain b
                JOIN pg_catalog.pg_type t ON t.oid = b.oid
                JOIN pg_catalog.pg_proc p ON p.oid = t.typsend
                JOIN pg_catalog.pg_type a ON a.oid = p.proargtypes[0]
                WHERE b.typtype <> 'd'`,
                [column.typeName],
              )
            ).rows[0]
            send = found ? (value: string) => `${found.send}((${value})::${found.argument})` : null
            sendFunctions.set(column.typeName, send)
          }
          const parameter = `$1::${column.typeName}`
          const stored = quote(column.name)
          const sameness = [
            ...(send ? [`${send(parameter)} = ${send(stored)}`] : []),
            ...(polygonColumns.includes(column.name)
              ? [`box_send(box(${parameter})) = box_send(box(${stored}))`]
              : []),
            // XML output and xml_send drop a declaration the stored text keeps.
            ...(xmlColumns.includes(column.name) ? [`${parameter}::text = ${stored}::text`] : []),
            ...(/(?:^|\.)xml\[\]$/u.test(column.typeName)
              ? [
                  `ARRAY(SELECT item::text FROM unnest(${parameter}) item) = ARRAY(SELECT item::text FROM unnest(${stored}) item)`,
                ]
              : []),
          ]
          const sent = publicValues.publicEncoder(codec)(value, column.name)
          const read = await pg
            .query<{ text: string; same: string }>(
              `SELECT ${parameter} AS text, (${sameness.length ? sameness.join(' AND ') : 'true'})::text AS same FROM (SELECT ${expressions.join(',')}) candidate`,
              [sent],
              { parsers: serverText, serializers: serverText },
            )
            .then(
              (result) => result.rows[0]!,
              (error: { code: string }) => ({ code: error.code }),
            )
          if (!('text' in read) || read.text !== text || read.same !== 'true') {
            withoutPublicValue.set(
              column.name,
              'code' in read
                ? `server rejects its own output as input with ${read.code}`
                : read.text === text
                  ? 'public value reads back as the same text but another stored value'
                  : 'public value reads back as another value',
            )
            inexactInputs.set(`${item.name}/${column.name}`, {
              text,
              read: 'code' in read ? read : read.text,
            })
            continue
          }
        }
        publicRow[column.name] = value
      }
      const evaluate = `evaluate${typeName(table.schema + '_' + table.name)}Checks`
      // Go reads its payload of each input. The evaluator entries take the evaluator's value of an
      // input without an exact public value, of one whose public reading the generated converter
      // leaves undecided, of an OID alias, whose public text names a catalog object, and of a
      // geometric value with a NaN coordinate, whose bits Go keeps and JavaScript does not; the
      // public API reads every other input, which is then the same value.
      const owner = `${table.schema}.${table.name}`
      const entryValues = new Map(withoutPublicValue)
      for (const column of inputColumns)
        if (texts[column.name] !== null && !entryValues.has(column.name))
          if (undecidedColumns.has(`${owner}\0${column.name}`))
            entryValues.set(column.name, 'public converter leaves the column type undecided')
          else if (oidColumns.includes(column.name))
            entryValues.set(column.name, 'OID alias read by its catalog name')
          else if (geometricColumns.includes(column.name) && texts[column.name]!.includes('NaN'))
            entryValues.set(column.name, 'JavaScript keeps no bits of a NaN coordinate')
      for (const name of entryValues.keys())
        if (!Object.hasOwn(internalRow, name))
          throw new Error(
            `${item.name}: ${name} has neither a public nor an evaluator value (${entryValues.get(name)}: ${JSON.stringify(inexactInputs.get(`${item.name}/${name}`))})`,
          )
      // A table's evaluation lists its domain columns' checks before its own; this suite compares
      // the table's own with the server's and Go's.
      const ownChecks = (
        results: readonly { owner: string; constraint: string; result: CheckResult }[],
      ) => results.filter((check) => check.owner === owner)
      // The evaluator entries, taking the evaluator's value of each input in `values` and the
      // public value of every other, as the generated checks report them.
      const runEntries = (
        values: ReadonlyMap<string, string>,
      ): { constraint: string; result: CheckResult }[] => {
        const checks = substitutable.get(item.schema)!
        checks.setCheckWorldSubstitute(
          (checkOwner, constraint, args) => {
            const reads = entryInputs.get(`${checkOwner}\0${constraint}`)
            if (reads?.length !== args.length)
              throw new Error(`${item.name}: cannot map the inputs of ${checkOwner}.${constraint}`)
            return args.map((arg, index) => {
              const { column, nullness: tested } = reads[index]!
              if (!values.has(column)) return arg
              return tested ? nullness(internalRow[column]) : internalRow[column]
            })
          },
          [...values.keys()],
        )
        try {
          return ownChecks(
            checks[evaluate]!(
              Object.fromEntries(Object.entries(publicRow).filter(([name]) => !values.has(name))),
            ),
          )
        } finally {
          checks.setCheckWorldSubstitute(undefined)
        }
      }
      const generatedEntryResults = runEntries(entryValues),
        entryResults = normalized(generatedEntryResults)
      // Go is given the evaluator's payload of an xml value, as stored, so it is compared with the
      // entries given that payload: the public reading of content that is no document waits on the
      // session's XML option, and the stored value does not.
      const goValues = new Map(entryValues)
      for (const name of xmlColumns)
        if (texts[name] !== null) goValues.set(name, 'Go reads the stored XML payload')
      for (const name of xmlColumns) {
        if (texts[name] === null || entryValues.has(name)) continue
        const { rows } = await pg.query<{ document: boolean }>(
          'SELECT xml_is_well_formed_document($1) AS document',
          [texts[name]],
        )
        if (rows[0]!.document) continue
        for (const [key, reads] of entryInputs)
          if (key.startsWith(`${owner}\0`) && reads.some(({ column }) => column === name))
            xmlOptionCases.set(
              `${item.name}/${key.slice(owner.length + 1)}`,
              `${owner}.${key.slice(owner.length + 1)}`,
            )
      }
      evaluatorResults.set(item.name, entryResults)
      if (entryValues.size > withoutPublicValue.size) {
        entryOnlyInputs.set(
          item.name,
          [...entryValues].filter(([name]) => !withoutPublicValue.has(name)).map(([, why]) => why),
        )
        const hoisted = new Set<string>()
        for (const [key, reads] of entryInputs)
          if (key.startsWith(`${owner}\0`) && reads.some(({ column }) => entryValues.has(column)))
            hoisted.add(key.slice(owner.length + 1))
        if (hoisted.size) substitutedConstraints.set(item.name, hoisted)
      }
      if (withoutPublicValue.size)
        internalCases.set(item.name, {
          reason: [...new Set(withoutPublicValue.values())].sort().join('; '),
          inputs: Object.fromEntries(withoutPublicValue),
        })
      else
        try {
          typescriptResults.set(item.name, normalized(ownChecks(generated[evaluate]!(publicRow))))
          publicCases.push(item.name)
        } catch (error) {
          // Every input here is the server's own value, so rejecting one is a defect.
          publicFailures.set(item.name, String(error))
        }
      // Go is compared with the generated results themselves, in the public shape.
      const results =
        goValues.size === entryValues.size ? generatedEntryResults : runEntries(goValues)
      const schemaCases = goCases.get(item.schema) ?? []
      schemaCases.push({
        name: item.name,
        table,
        row: goRow,
        numericColumns,
        uuidColumns,
        textPayloadColumns,
        floatColumns,
        pointColumns,
        lineColumns,
        lsegColumns,
        xidColumns,
        cidColumns,
        tidColumns,
        internalCharColumns,
        pgLsnColumns,
        xid8Columns,
        snapshotColumns,
        jsonColumns,
        jsonbColumns,
        jsonpathColumns,
        xmlColumns,
        arrayColumns: [...arrayColumns, ...vectorColumns],
        rangeColumns,
        compositeColumns,
        multirangeColumns,
        oidColumns,
        moneyColumns,
        polygonColumns,
        pathColumns,
        circleColumns,
        boxColumns,
        timeColumns,
        timetzColumns,
        intervalColumns,
        dateColumns,
        timestampColumns,
        timestamptzColumns,
        results,
      })
      goCases.set(item.schema, schemaCases)
    }
    await progress('go-test-source-write')
    {
      const uses = goUses!
      goUses = undefined
      const goTests = new Map(
        [...goCases].map(([schema, schemaCases]) => {
          const packageDirectory = join(directory, 'schema', goSchemaDirectory(schema))
          const use = uses.find((item) => item.checks.path.startsWith(packageDirectory + sep))!
          return [
            use,
            {
              path: join(packageDirectory, 'checks_test.go'),
              content: renderGoCheckTests(schema, schemaCases, {
                values: goRuntimeModule,
                dateRuntime: `${goRuntimeModule}/checkruntime`,
              }),
            },
          ] as const
        }),
      )
      goCases.clear()
      await write([...goTests.values()])
      // The packages' one evaluator holds what their checks and their tests reach.
      await progress('go-evaluator')
      const evaluator = goTarget.renderShared!(
        uses.map((use) => {
          const test = goTests.get(use)
          return test ? { ...use, sources: [...use.sources, test.content] } : use
        }),
      )
      goTests.clear()
      expect(evaluator.diagnostics).toEqual([])
      await write(evaluator.artifacts)
    }
    await progress('go-test')
    await run('go', ['test', '-mod=mod', '-p', '2', './...'], {
      cwd: directory,
      env: {
        ...process.env,
        GOCACHE: checkGoCacheDirectory,
        GOGC: process.env['GOGC'] ?? '50',
        GOMEMLIMIT: process.env['GOMEMLIMIT'] ?? '4GiB',
      },
    }).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr, { cause: error })
    })
    await progress('complete')
  }, 1_800_000)

  afterAll(async () => {
    if (pg && !pg.closed) await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  it.runIf(worlds.some((world) => world.name === '027_survey_positions'))(
    'rejects malformed point values and internal payloads and defers an unsupplied one',
    async () => {
      const table = catalog.tables.find(
        (table) => table.schema === 'world_027_survey_positions' && table.name === 'survey_matches',
      )!
      const evaluate = generated[`evaluate${typeName(table.schema + '_' + table.name)}Checks`]!
      const valid = (await publicValueConstructors()).point('(0,0)')
      const baseline = {
        candidate_point: valid,
        reference_point: valid,
        recorded_match: true,
        choose_candidate: true,
        recorded_selection: new Uint8Array(16),
        recorded_coalesced: new Uint8Array(16),
        skip_validation: false,
      }
      for (const result of evaluate({ ...baseline, candidate_point: undefined }))
        expect(result.result, result.constraint).toMatchObject({
          ok: false,
          error: { kind: 'database', message: expect.stringMatching(/./u) },
        })
      // Text, coordinates of no point made by its constructor and the evaluator's payloads are not
      // points.
      for (const candidate of [
        '(0,0)',
        {},
        { x: 0 },
        { x: 0, y: 0 },
        { x: 0n, y: 0n },
        [0, 0],
        { kind: 'Value', value: { x: 0n, y: 0n } },
        { kind: 'Invalid' },
        { kind: 'Value', value: null },
        { kind: 'Value', value: { x: 0, y: 0 } },
        { kind: 'Value', value: { x: 0n } },
        { kind: 'Value', value: { x: 0n, y: 0 } },
        { kind: 'Value', value: { x: 9223372036854775808n, y: 0n } },
        { kind: 'Value', value: { x: -9223372036854775809n, y: 0n } },
        { kind: 'Value', value: { x: 0n, y: 9223372036854775808n } },
        { kind: 'Value', value: { x: 0n, y: -9223372036854775809n } },
        { kind: 'Value', value: { x: 0n, y: 0n, wireKnown: 'yes' } },
      ]) {
        expect(
          () => evaluate({ ...baseline, candidate_point: candidate }),
          JSON.stringify(candidate, (_key, item) =>
            typeof item === 'bigint' ? String(item) : item,
          ),
        ).toThrow(TypeError)
      }
      const missing: Record<string, unknown> = { ...baseline }
      delete missing.candidate_point
      for (const { result } of evaluate(missing))
        expect(result).toMatchObject({ ok: false, error: { kind: 'database' } })
      expect(normalized(evaluate(baseline)).map(({ result }) => result)).toEqual([
        { certain: true, value: true },
        { certain: true, value: true },
        { certain: true, value: true },
      ])
      const nullResults = Object.fromEntries(
        normalized(evaluate({ ...baseline, candidate_point: null })).map(
          ({ constraint, result }) => [constraint, result],
        ),
      )
      expect(nullResults).toEqual({
        survey_coalesced: { certain: true, value: true },
        survey_same_position: { certain: true, value: null },
        survey_selection: { certain: true, value: null },
      })
    },
  )

  it.runIf(worlds.some((world) => world.name === '027_survey_positions'))(
    'compares a public NaN coordinate as the server reads it, deferring only its wire bytes',
    async () => {
      const table = catalog.tables.find(
        (table) => table.schema === 'world_027_survey_positions' && table.name === 'survey_matches',
      )!
      const evaluate = generated[`evaluate${typeName(table.schema + '_' + table.name)}Checks`]!
      // A public NaN coordinate carries no wire bits, so a comparison of values decides and one of
      // the bytes sent stays open.
      const point = (await publicValueConstructors()).point('(NaN,0)')
      const serverBytes = (
        await pg.query<{ wire: Uint8Array }>("SELECT point_send(point('NaN'::float8, 0)) AS wire")
      ).rows[0]!.wire
      const evaluated = (recorded: Uint8Array) =>
        Object.fromEntries(
          normalized(
            evaluate({
              candidate_point: point,
              reference_point: point,
              recorded_match: true,
              choose_candidate: true,
              recorded_selection: recorded,
              recorded_coalesced: recorded,
              skip_validation: false,
            }),
          ).map(({ constraint, result }) => [constraint, result]),
        )
      for (const recorded of [new Uint8Array(16), serverBytes])
        expect(evaluated(recorded)).toEqual({
          survey_same_position: { certain: true, value: true },
          survey_selection: { certain: false },
          survey_coalesced: { certain: false },
        })
    },
  )

  it.runIf(worlds.some((world) => world.name === '014_shipment_defaults'))(
    'defers enum hashes without deployment OIDs while retaining label comparisons and lazy states',
    () => {
      const table = catalog.tables.find(
        (table) =>
          table.schema === 'world_014_shipment_defaults' &&
          table.name === 'shipment_stage_decisions',
      )!
      const evaluate = generated[`evaluate${typeName(table.schema + '_' + table.name)}Checks`]!
      const row = {
        stage: 'ready',
        peer: 'held',
        larger_stage: 'held',
        smaller_stage: 'ready',
        comparison_record: -1,
        less_record: true,
        not_after_record: true,
        greater_record: false,
        not_before_record: false,
        seed: 0n,
        skip: false,
      }
      const results = Object.fromEntries(
        normalized(evaluate(row)).map(({ constraint, result }) => [constraint, result]),
      )
      expect(results.stage_larger).toEqual({ certain: true, value: true })
      expect(results.stage_smaller).toEqual({ certain: true, value: true })
      for (const constraint of ['stage_selected_hash', 'stage_selected_seeded_hash']) {
        expect(results[constraint]).toEqual({ certain: false })
        const skipped = normalized(evaluate({ ...row, skip: true })).find(
          (c) => c.constraint === constraint,
        )!
        expect(skipped.result).toEqual({ certain: true, value: true })
        const nulls = normalized(
          evaluate({ ...row, stage: null, peer: null, larger_stage: null, smaller_stage: null }),
        ).find((c) => c.constraint === constraint)!
        expect(nulls.result).toEqual({ certain: true, value: null })
      }
    },
  )

  it.each(cases)('$name', async (item) => {
    const table = catalog.tables.find(
      (table) => table.schema === item.schema && table.name === item.relation,
    )!
    await pg.exec(`SET search_path = ${quote(item.schema)}, public`)
    await pg.exec('BEGIN')
    let rejected:
      { code: string; constraint?: string; schema?: string; dataType?: string } | undefined
    try {
      await pg.query(item.sql)
    } catch (error) {
      const failure = error as { code: string; constraint?: string }
      expect(failure.code, `${item.name}: malformed INSERT SQLSTATE`).toMatch(/^[A-Z0-9]{5}$/u)
      rejected = failure
    } finally {
      await pg.exec('ROLLBACK')
    }
    expect((await pg.query<{ schema: string }>('SELECT current_schema() AS schema')).rows).toEqual([
      { schema: item.schema },
    ])
    const results = evaluatorResults.get(item.name)!
    const publicResults = typescriptResults.get(item.name)
    if (publicResults) {
      const publicNames = publicResults.map(({ constraint }) => constraint)
      const entryNames = results.map(({ constraint }) => constraint)
      const substituted = substitutedConstraints.get(item.name)
      if (!substituted) expect(publicNames).toEqual(entryNames)
      else {
        // When evaluator entries substitute a catalog-dependent column (reg*, money), public
        // results defer while reading that column and checkOrder hoists those readings ahead of
        // verdicts; non-hoisted constraints keep the exact same order.
        expect([...publicNames].sort()).toEqual([...entryNames].sort())
        const hoisted = new Set(
          publicResults
            .filter((check) => !check.result.certain && substituted.has(check.constraint))
            .map(({ constraint }) => constraint),
        )
        expect(publicNames.filter((name) => !hoisted.has(name))).toEqual(
          entryNames.filter((name) => !hoisted.has(name)),
        )
      }
    }
    if (checkWorlds.has(item.name.split('/')[0]!))
      for (const check of results)
        expect(
          check.result.certain ||
            catalogDependentChecks.has(`${item.schema}.${table.name}.${check.constraint}`) ||
            buildDependentChecks.has(`${item.schema}.${table.name}.${check.constraint}`) ||
            binaryContextCases.has(`${item.name}/${check.constraint}`) ||
            declaredValueContextCases.has(`${item.name}/${check.constraint}`) ||
            zoneFileCases.has(`${item.name}/${check.constraint}`) ||
            xmlOptionCases.has(`${item.name}/${check.constraint}`),
          `${item.name}/${check.constraint}: unexpected deferral in CHECK world`,
        ).toBe(true)
    const row = inputs.get(item.name)!
    const select = table.columns
      .filter((column) => Object.hasOwn(row, column.name))
      .map(
        (column) =>
          `CAST(${item.values.has(column.name) ? deparseWorldSql(item.values.get(column.name)!) : 'NULL'} AS ${column.typeName})${oracleCollation(column)} AS ${quote(column.name)}`,
      )
      .join(',')
    const generatedColumns = table.columns
      .filter((column) => column.generated !== 'none')
      .map((column) => {
        if (!column.defaultExpr) throw new Error(`${item.name}: missing generated expression`)
        return `(${column.defaultExpr})${oracleCollation(column)} AS ${quote(column.name)}`
      })
    const candidate = generatedColumns.length
      ? `SELECT inputs.*, ${generatedColumns.join(',')} FROM (SELECT ${select}) AS inputs`
      : `SELECT ${select}`
    const oracleResults: (Result & { postgres: OracleOutcome })[] = []
    const domainErrors = new Set<string>()
    for (const { constraint, result, message } of results) {
      const identity = `${item.schema}.${table.name}.${constraint}`
      const counts = coverage.get(identity) ?? {
        constraint: identity,
        definition: table.constraints.find((candidate) => candidate.name === constraint)!
          .definition,
        true: 0,
        false: 0,
        null: 0,
        error: 0,
        unknown: 0,
        unimplemented: 0,
        postgres: { true: 0, false: 0, null: 0, error: 0 },
      }
      counts[
        result.certain
          ? result.error
            ? 'error'
            : result.value === null
              ? 'null'
              : result.value
                ? 'true'
                : 'false'
          : result.unimplemented
            ? 'unimplemented'
            : 'unknown'
      ]++
      coverage.set(identity, counts)
      const expression = checkOracles.expression(identity, 'candidate')
      let expected: OracleOutcome
      try {
        expected = (
          await pg.query<{ value: boolean | null }>(
            `WITH candidate AS MATERIALIZED (${candidate})
              SELECT (${expression}) AS value FROM candidate`,
          )
        ).rows[0]!.value
      } catch (error) {
        const code = (error as { code: string }).code
        const failure = error as { schema?: string; dataType?: string; constraint?: string }
        if (code === '23514' && failure.dataType)
          domainErrors.add(JSON.stringify([failure.schema, failure.dataType, failure.constraint]))
        expect(code, `${item.name}/${constraint}: malformed CHECK SQLSTATE`).toMatch(
          /^[A-Z0-9]{5}$/u,
        )
        expected = { error: code }
      }
      const oracleError =
        expected !== null && typeof expected === 'object' ? expected.error : undefined
      counts.postgres[
        oracleError ? 'error' : expected === null ? 'null' : expected ? 'true' : 'false'
      ]++
      oracleResults.push({ constraint, result, message, postgres: expected })
      // The public CHECK API decides as the server does wherever it decides; where it defers and
      // the evaluator entry decides, the deferral is counted.
      const publicCheck = publicResults?.find((candidate) => candidate.constraint === constraint)
      if (publicCheck?.result.certain)
        expect(
          publicCheck.result,
          `${item.name}/${constraint}: public CHECK API differs from PostgreSQL`,
        ).toEqual(
          oracleError ? { certain: true, error: oracleError } : { certain: true, value: expected },
        )
      else if (publicCheck) {
        expect(publicCheck.message, `${item.name}/${constraint}: missing diagnostic`).toEqual(
          expect.any(String),
        )
        if (result.certain) publicDeferrals.set(`${item.name}/${constraint}`, publicCheck.message!)
      }
      if (!result.certain) {
        expect(message, `${item.name}/${constraint}: missing diagnostic`).toEqual(
          expect.any(String),
        )
        expect(message!.length).toBeGreaterThan(0)
        unknownComparisons++
        continue
      }
      expect(
        result,
        `${item.name}/${constraint}: generated CHECK evaluator entry differs from PostgreSQL`,
      ).toEqual(
        oracleError ? { certain: true, error: oracleError } : { certain: true, value: expected },
      )
      if (oracleError) {
        expect(
          rejected,
          `${item.name}/${constraint}: evaluation errors must reject the INSERT`,
        ).toBeDefined()
        expect(message, `${item.name}/${constraint}: missing error diagnostic`).toEqual(
          expect.any(String),
        )
        expect(message!.length).toBeGreaterThan(0)
      }
      definite++
      if (expected === false)
        expect(rejected, `${item.name}/${constraint}: INSERT must reject`).toBeDefined()
    }
    const domainViolation = rejected?.code === '23514' && rejected.dataType !== undefined
    if (domainViolation) {
      let domain = catalog.domains.find(
        (item) => item.schema === rejected!.schema && item.name === rejected!.dataType,
      )
      expect(
        domain,
        `${item.name}: domain CHECK diagnostic must identify a captured domain`,
      ).toBeDefined()
      const seen = new Set<number>()
      let declared = false
      while (domain && !seen.has(domain.oid)) {
        seen.add(domain.oid)
        declared ||= domain.checks.some((check) => check.name === rejected!.constraint)
        domain = catalog.domains.find((item) => item.oid === domain!.baseTypeOid)
      }
      expect(
        declared,
        `${item.name}: domain CHECK diagnostic must identify a declared constraint`,
      ).toBe(true)
      expect(
        domainErrors.has(
          JSON.stringify([rejected!.schema, rejected!.dataType, rejected!.constraint]),
        ),
        `${item.name}: domain CHECK failure must occur in a CHECK expression oracle`,
      ).toBe(true)
    }
    if (rejected?.code === '23514' && !domainViolation) {
      databaseRejections++
      const result = results.find((result) => result.constraint === rejected!.constraint)?.result
      expect(
        result,
        `${item.name}: database constraint absent from generated validator`,
      ).toBeDefined()
      if (result!.certain) {
        expect(result).toEqual({ certain: true, value: false })
        localRejections++
      }
    } else if (rejected) {
      databaseRejections++
      expect(
        oracleResults.some(
          ({ postgres }) =>
            postgres !== null && typeof postgres === 'object' && postgres.error === rejected!.code,
        ),
        `${item.name}: INSERT error must originate in a CHECK`,
      ).toBe(true)
      if (results.some(({ result }) => result.certain && result.error === rejected!.code))
        localRejections++
    } else
      expect(
        results.filter(({ result }) => result.certain && (result.error || result.value === false)),
      ).toEqual([])
    caseResults.push({
      name: item.name,
      schema: item.schema,
      relation: item.relation,
      database: rejected
        ? { accepted: false, constraint: rejected.constraint, sqlstate: rejected.code }
        : { accepted: true },
      sql: item.sql,
      checks: oracleResults,
    })
  })

  it('exercises definite evaluation and local rejection', async () => {
    expect(definite).toBeGreaterThan(0)
    expect(localRejections).toBeGreaterThan(0)
    expect(caseResults).toHaveLength(cases.length)
    const zoneFilesDecideName = await zoneFilesDecide(pg, true)
    for (const [identity, { constraint, zone }] of zoneFileCases) {
      const slash = identity.lastIndexOf('/')
      const item = caseResults.find((row) => row.name === identity.slice(0, slash))
      if (scoped && !worlds.some((world) => identity.startsWith(world.name + '/'))) continue
      expect(item, identity).toBeDefined()
      const check = item!.checks.find((row) => row.constraint === identity.slice(slash + 1))!
      expect.soft(check.result.certain, identity).toBe(false)
      expect(`${item!.schema}.${item!.relation}.${check.constraint}`, identity).toBe(constraint)
      expect(item!.sql, identity).toContain(`'${zone}'`)
      expect(zoneFilesDecideName(zone), identity).toBe(true)
    }
    for (const [identity, constraint] of declaredValueContextCases) {
      const slash = identity.lastIndexOf('/')
      const item = caseResults.find((row) => row.name === identity.slice(0, slash))
      if (scoped && !worlds.some((world) => identity.startsWith(world.name + '/'))) continue
      expect(item, identity).toBeDefined()
      const check = item!.checks.find((row) => row.constraint === identity.slice(slash + 1))!
      expect.soft(check.result.certain, identity).toBe(false)
      expect(`${item!.schema}.${item!.relation}.${check.constraint}`, identity).toBe(constraint)
      expect(item!.database.accepted, identity).toBe(true)
      expect(check.postgres, identity).toBe(true)
    }
    if (!scoped) {
      for (const [identity, constraint] of binaryContextCases) {
        const slash = identity.lastIndexOf('/')
        const item = caseResults.find((row) => row.name === identity.slice(0, slash))!
        const check = item.checks.find((row) => row.constraint === identity.slice(slash + 1))!
        expect(check.result.certain, identity).toBe(false)
        expect(`${item.schema}.${item.relation}.${check.constraint}`, identity).toBe(constraint)
        expect(item.database.accepted, identity).toBe(true)
        expect(check.postgres, identity).toBe(true)
      }
      for (const identity of sessionDependentCases.values()) {
        const measured = coverage.get(identity)!
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        for (const state of ['true', 'false', 'null'] as const)
          expect(measured[state], identity).toBeGreaterThan(0)
      }
      for (const identity of catalogDependentChecks) {
        const measured = coverage.get(identity)!
        expect(measured.unknown, identity).toBeGreaterThan(0)
        expect(measured.null, identity).toBeGreaterThan(0)
        expect(measured.true, identity).toBeGreaterThan(0)
      }
      for (const [table, names] of [
        [
          'shift_presence_reports',
          ['presence_local', 'presence_zoned', 'presence_duration', 'presence_pair'],
        ],
        ['shift_templates', ['shift_clock_order', 'shift_duration']],
        ['service_windows', ['service_duration_bounds', 'service_duration_span']],
        ['zoned_dispatches', ['dispatch_local_clock', 'dispatch_adjustment']],
        [
          'duration_imports',
          [
            'duration_import_match',
            'duration_import_precision',
            'duration_import_justify',
            'duration_import_scale',
          ],
        ],
        ['clock_imports', ['clock_import_local', 'clock_import_zoned', 'clock_import_label']],
        [
          'maintenance_adjustments',
          [
            'maintenance_parts',
            'maintenance_precision',
            'maintenance_day',
            'maintenance_clock',
            'maintenance_elapsed',
          ],
        ],
        [
          'departure_plans',
          ['departure_calendar_clock', 'departure_calendar_instant', 'departure_clock_precision'],
        ],
        [
          'shift_audit_fields',
          [
            'audit_local_field',
            'audit_zoned_field',
            'audit_local_legacy',
            'audit_zoned_legacy',
            'audit_local_digest',
            'audit_zoned_digest',
            'audit_local_seeded_digest',
            'audit_zoned_seeded_digest',
            'audit_local_adjustment',
            'audit_zoned_adjustment',
          ],
        ],
        [
          'duration_audit_fields',
          [
            'audit_duration_field',
            'audit_duration_legacy',
            'audit_duration_truncation',
            'audit_duration_digest',
            'audit_duration_seeded_digest',
          ],
        ],
        [
          'event_bucket_records',
          ['event_local_bucket', 'event_instant_bucket', 'event_calendar_age'],
        ],
        [
          'zoned_calendar_adjustments',
          ['zoned_calendar_add', 'zoned_calendar_subtract', 'zoned_calendar_return'],
        ],
        [
          'local_shift_conflicts',
          [
            'local_conflict_endpoints',
            'local_conflict_first_duration',
            'local_conflict_second_duration',
            'local_conflict_both_durations',
          ],
        ],
        [
          'calendar_shift_conflicts',
          [
            'calendar_conflict_endpoints',
            'calendar_conflict_first_duration',
            'calendar_conflict_second_duration',
            'calendar_conflict_both_durations',
          ],
        ],
        ['zoned_shift_conflicts', ['zoned_conflict_forward', 'zoned_conflict_reverse']],
        ['instant_shift_conflicts', ['instant_conflict_forward', 'instant_conflict_reverse']],
        ['calendar_field_records', ['calendar_field_value', 'calendar_field_wire']],
        ['clock_tolerances', ['tolerance_local', 'tolerance_zoned']],
        [
          'calendar_tolerances',
          ['tolerance_calendar_day', 'tolerance_calendar_clock', 'tolerance_duration'],
        ],
        [
          'fixed_zone_records',
          [
            'fixed_zone_instant',
            'fixed_zone_local',
            'fixed_zone_clock',
            'fixed_zone_label',
            'fixed_zone_offset',
          ],
        ],
      ] as const) {
        for (const name of names) {
          const identity = `world_026_shift_schedules.${table}.${name}`
          const measured = coverage.get(identity)!
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
          expect(measured.true, identity).toBeGreaterThan(0)
          expect(measured.false, identity).toBeGreaterThan(0)
        }
      }
      for (const [world, table, names] of [
        [
          '028_axis_guides',
          'guide_axes',
          ['guide_wire', 'guide_presence', 'guide_horizontal', 'guide_vertical'],
        ],
        ['028_axis_guides', 'guide_matches', ['guide_same', 'guide_selected', 'guide_default']],
        ['028_axis_guides', 'guide_imports', ['import_equation', 'import_wire', 'import_present']],
        [
          '028_axis_guides',
          'guide_constructions',
          ['construction_equation', 'construction_horizontal', 'construction_vertical'],
        ],
        [
          '028_axis_guides',
          'guide_relations',
          [
            'relation_parallel',
            'relation_perpendicular',
            'relation_crossing',
            'relation_point',
            'relation_distance',
          ],
        ],
        [
          '028_axis_guides',
          'guide_projections',
          ['projection_on_axis', 'projection_closest', 'projection_distance'],
        ],
        [
          '028_axis_guides',
          'guide_segment_imports',
          [
            'segment_import_wire',
            'segment_import_length',
            'segment_import_center',
            'segment_import_horizontal',
            'segment_import_vertical',
            'segment_import_present',
          ],
        ],
        [
          '028_axis_guides',
          'guide_segment_relations',
          [
            'segment_relation_same',
            'segment_relation_length',
            'segment_relation_parallel',
            'segment_relation_perpendicular',
            'segment_relation_selected',
          ],
        ],
        [
          '028_axis_guides',
          'guide_segment_constructions',
          ['segment_construct_same', 'segment_construct_wire'],
        ],
        [
          '028_axis_guides',
          'guide_segment_crossings',
          [
            'segment_cross_intersects',
            'segment_cross_point',
            'segment_cross_distance',
            'segment_cross_closest',
            'segment_cross_line_intersects',
            'segment_cross_on_line',
            'segment_cross_line_distance',
            'segment_cross_line_closest',
          ],
        ],
        [
          '028_axis_guides',
          'guide_segment_projections',
          ['segment_project_on', 'segment_project_closest', 'segment_project_distance'],
        ],
        [
          '028_axis_guides',
          'guide_regions',
          [
            'region_wire',
            'region_area',
            'region_width',
            'region_height',
            'region_center',
            'region_diagonal',
            'region_present',
          ],
        ],
        ['028_axis_guides', 'guide_region_imports', ['region_import_same', 'region_import_wire']],
        [
          '028_axis_guides',
          'guide_region_relations',
          ['region_relation_same', 'region_relation_area', 'region_relation_distance'],
        ],
        [
          '028_axis_guides',
          'guide_region_spatial',
          [
            'region_space_horizontal',
            'region_space_vertical',
            'region_space_topology',
            'region_space_intersection',
            'region_space_container',
          ],
        ],
        [
          '028_axis_guides',
          'guide_region_contacts',
          [
            'region_contact_point_inside',
            'region_contact_segment_inside',
            'region_contact_crossings',
            'region_contact_point_closest',
            'region_contact_point_distance',
            'region_contact_segment_closest',
            'region_contact_segment_distance',
          ],
        ],
        [
          '028_axis_guides',
          'guide_region_transforms',
          [
            'region_transform_addition',
            'region_transform_subtraction',
            'region_transform_scale',
            'region_transform_division',
          ],
        ],

        [
          '025_sensor_measurements',
          'calibrated_magnitudes',
          ['calibrated_magnitude_value', 'calibrated_magnitude_wire'],
        ],
        ['027_survey_positions', 'survey_locations', ['location_wire', 'location_presence']],
        [
          '027_survey_positions',
          'coordinate_constructions',
          ['construction_position', 'construction_wire'],
        ],
        [
          '027_survey_positions',
          'survey_matches',
          ['survey_same_position', 'survey_selection', 'survey_coalesced'],
        ],
        ['027_survey_positions', 'survey_offsets', ['offset_sum', 'offset_difference']],
        ['027_survey_positions', 'survey_transforms', ['transform_product', 'transform_quotient']],
        [
          '027_survey_positions',
          'survey_measurements',
          [
            'measurement_distance',
            'measurement_slope',
            'measurement_left',
            'measurement_right',
            'measurement_above',
            'measurement_below',
            'measurement_horizontal',
            'measurement_vertical',
          ],
        ],
        [
          '027_survey_positions',
          'survey_imports',
          ['import_position', 'import_wire', 'import_origin'],
        ],
        [
          '027_survey_positions',
          'survey_slope_reports',
          ['slope_nan', 'slope_present', 'slope_scalar_cast'],
        ],
      ] as const) {
        for (const name of names) {
          const identity = `world_${world}.${table}.${name}`
          const measured = coverage.get(identity)!
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
          expect(measured.true, identity).toBeGreaterThan(0)
          expect(measured.false, identity).toBeGreaterThan(0)
        }
      }
      let numericFunctionConstraints = 0
      for (const table of [
        'shipment_fee_sign',
        'shipment_fee_scale',
        'shipment_fee_whole',
        'shipment_fee_precision',
      ]) {
        const checks = [...coverage].filter(([identity]) =>
          identity.startsWith(`world_014_shipment_defaults.${table}.`),
        )
        expect(checks.length, table).toBeGreaterThan(0)
        for (const [identity, measured] of checks) {
          for (const kind of ['true', 'false', 'null'] as const)
            expect(measured[kind], identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
          numericFunctionConstraints++
        }
      }
      expect(numericFunctionConstraints).toBe(18)
      for (const [world, table, count] of [
        ['013_label_registry', 'unicode_labels', 3],
        ['011_flight_arrivals', 'arrival_calendar_buckets', 1],
        ['011_flight_arrivals', 'arrival_calendar_fields', 1],
        ['011_flight_arrivals', 'arrival_calendar_zone_buckets', 1],
        ['011_flight_arrivals', 'arrival_calendar_clock_fields', 3],
        ['014_shipment_defaults', 'shipment_fee_small_units', 2],
        ['014_shipment_defaults', 'shipment_fee_regular_units', 2],
        ['014_shipment_defaults', 'shipment_fee_bulk_units', 2],
      ] as const) {
        const checks = [...coverage].filter(([identity]) =>
          identity.startsWith(`world_${world}.${table}.`),
        )
        expect(checks).toHaveLength(count)
        for (const [identity, measured] of checks) {
          for (const kind of ['true', 'false', 'null'] as const)
            expect(measured[kind], identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        }
      }
      for (const identity of [
        'world_014_shipment_defaults.shipment_fee_small_units.fee_small_rounded',
        'world_014_shipment_defaults.shipment_fee_regular_units.fee_regular_rounded',
        'world_014_shipment_defaults.shipment_fee_bulk_units.fee_bulk_rounded',
        'world_011_flight_arrivals.arrival_calendar_fields.arrival_calendar_field',
        'world_011_flight_arrivals.flight_arrivals.arrival_interpretation',
        'world_011_flight_arrivals.arrival_displays.displayed_arrival',
        'world_012_package_capacity.package_capacity.area_limit',
        'world_012_package_capacity.package_capacity.slot_limit',
        'world_012_package_capacity.package_capacity.whole_batches',
        'world_012_package_capacity.package_capacity.adjustment_limit',
        'world_012_package_capacity.compact_stock_corrections.compact_correction',
        'world_012_package_capacity.compact_inventory_adjustments.compact_adjustment',
        'world_012_package_capacity.tiny_inventory_adjustments.tiny_adjustment',
        'world_012_package_capacity.bulk_package_products.bulk_package_product',
        'world_012_package_capacity.chosen_package_counts.chosen_double',
        'world_012_package_capacity.chosen_package_counts.chosen_ratio',
        'world_014_shipment_defaults.replenishment_picks.fallback_double',
        'world_014_shipment_defaults.replenishment_picks.fallback_ratio',
        'world_012_package_capacity.mixed_batch_remainders.small_integer_remainder',
        'world_012_package_capacity.mixed_batch_remainders.integer_small_remainder',
        'world_012_package_capacity.mixed_batch_remainders.small_big_remainder',
        'world_012_package_capacity.mixed_batch_remainders.big_small_remainder',
        'world_012_package_capacity.mixed_batch_remainders.integer_big_remainder',
        'world_012_package_capacity.mixed_batch_remainders.big_integer_remainder',
        'world_012_package_capacity.mixed_batch_remainders.widened_remainder_call',
        'world_012_package_capacity.bulk_package_divisions.bulk_package_quotient',
        'world_012_package_capacity.bulk_package_divisions.bulk_package_remainder',
        'world_012_package_capacity.mixed_bulk_packages.bulk_small_product',
        'world_012_package_capacity.mixed_bulk_packages.small_bulk_product',
        'world_012_package_capacity.mixed_bulk_packages.bulk_integer_product',
        'world_012_package_capacity.mixed_bulk_packages.integer_bulk_product',
        'world_012_package_capacity.mixed_bulk_packages.bulk_small_quotient',
        'world_012_package_capacity.mixed_bulk_packages.small_bulk_quotient',
        'world_012_package_capacity.mixed_bulk_packages.bulk_integer_quotient',
        'world_012_package_capacity.mixed_bulk_packages.integer_bulk_quotient',
        'world_012_package_capacity.bulk_stock_reconciliations.bulk_stock_balance',
        'world_012_package_capacity.bulk_warehouse_corrections.bulk_correction_reversal',
        'world_012_package_capacity.bulk_warehouse_corrections.bulk_correction_magnitude',
        'world_012_package_capacity.mixed_bulk_adjustments.bulk_small_total',
        'world_012_package_capacity.mixed_bulk_adjustments.small_bulk_total',
        'world_012_package_capacity.mixed_bulk_adjustments.bulk_integer_total',
        'world_012_package_capacity.mixed_bulk_adjustments.integer_bulk_total',
        'world_012_package_capacity.mixed_bulk_adjustments.bulk_small_residual',
        'world_012_package_capacity.mixed_bulk_adjustments.small_bulk_balance',
        'world_012_package_capacity.mixed_bulk_adjustments.bulk_integer_residual',
        'world_012_package_capacity.mixed_bulk_adjustments.integer_bulk_balance',
      ]) {
        const measured = coverage.get(identity)!
        // The server's errors in rows whose zone name the deployment's zone files decide.
        const deferredErrors = [...zoneFileCases].filter(([name, { constraint }]) => {
          const slash = name.lastIndexOf('/')
          const postgres = caseResults
            .find((row) => row.name === name.slice(0, slash))
            ?.checks.find((row) => row.constraint === name.slice(slash + 1))?.postgres
          return constraint === identity && typeof postgres === 'object' && postgres !== null
        }).length
        expect(measured.error + deferredErrors, identity).toBeGreaterThan(0)
        expect(measured.error + deferredErrors, identity).toBe(measured.postgres.error)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      let integerFunctionConstraints = 0
      for (const table of [
        'stock_count_comparisons',
        'stock_integer_masks',
        'stock_count_math',
        'stock_window_bounds',
        'stock_boolean_records',
        'stock_radix_records',
        'stock_hash_records',
      ]) {
        const prefix = `world_012_package_capacity.${table}.`
        const checks = [...coverage].filter(([identity]) => identity.startsWith(prefix))
        expect(checks.length, table).toBeGreaterThan(0)
        for (const [identity, measured] of checks) {
          for (const kind of ['true', 'false', 'null'] as const)
            expect(measured[kind], identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
          integerFunctionConstraints++
        }
      }
      expect(integerFunctionConstraints).toBe(74)
      let temporalFunctionConstraints = 0
      for (const table of [
        'flight_date_order',
        'flight_timestamp_order',
        'flight_instant_order',
        'flight_mixed_order',
        'flight_calendar_shift',
        'flight_precision',
      ]) {
        const prefix = `world_011_flight_arrivals.${table}.`
        const checks = [...coverage].filter(([identity]) => identity.startsWith(prefix))
        expect(checks.length, table).toBeGreaterThan(0)
        for (const [identity, measured] of checks) {
          for (const kind of ['true', 'false', 'null'] as const)
            expect(measured[kind], identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
          temporalFunctionConstraints++
        }
      }
      expect(temporalFunctionConstraints).toBe(40)
      for (const name of [
        'chosen_pair',
        'chosen_stock',
        'chosen_baseline',
        'chosen_double',
        'chosen_ratio',
        'chosen_nested',
        'chosen_simple',
        'chosen_without_else',
      ]) {
        const identity = `world_012_package_capacity.chosen_package_counts.${name}`
        const measured = coverage.get(identity)!
        expect(measured.true, identity).toBeGreaterThan(0)
        expect(measured.false, identity).toBeGreaterThan(0)
        expect(measured.null, identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      for (const [table, names] of [
        [
          'replenishment_picks',
          ['fallback_units', 'fallback_baseline', 'fallback_double', 'fallback_ratio'],
        ],
        [
          'delivery_defaults',
          ['fallback_day', 'fallback_schedule', 'fallback_confirmation', 'fallback_enabled'],
        ],
        ['shipment_labels', ['fallback_label', 'fallback_code', 'fallback_fee', 'fallback_stage']],
      ] as const) {
        for (const name of names) {
          const identity = `world_014_shipment_defaults.${table}.${name}`
          const measured = coverage.get(identity)!
          expect(measured.true, identity).toBeGreaterThan(0)
          expect(measured.false, identity).toBeGreaterThan(0)
          expect(measured.null, identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        }
      }
      for (const [table, names] of [
        [
          'network_peers',
          [
            'peer_within_allowed',
            'peer_in_address_range',
            'peer_default_recorded',
            'peer_selected_recorded',
          ],
        ],
        ['network_subnets', ['subnet_strictly_inside_parent', 'subnet_avoids_forbidden']],
        ['network_imports', ['import_address_parsed', 'import_network_parsed']],
        [
          'network_allocations',
          [
            'allocation_shifted',
            'allocation_shifted_reverse',
            'allocation_restored',
            'allocation_distance',
          ],
        ],
        [
          'network_plans',
          [
            'plan_family',
            'plan_prefix',
            'plan_same_family',
            'plan_network',
            'plan_broadcast',
            'plan_netmask',
            'plan_hostmask',
            'plan_converted',
            'plan_combined',
          ],
        ],
        [
          'network_outputs',
          [
            'output_host',
            'output_text',
            'output_abbrev',
            'output_cidr_abbrev',
            'output_inet_send',
            'output_cidr_send',
            'output_hash',
            'output_hash_extended',
          ],
        ],
        [
          'hardware_devices',
          [
            'device_nonzero',
            'device_in_range',
            'device_allowed',
            'device_comparison',
            'device_selected',
            'device_default',
            'device_recognized',
          ],
        ],
        [
          'hardware_interfaces',
          [
            'interface_nonzero',
            'interface_in_range',
            'interface_allowed',
            'interface_comparison',
            'interface_selected',
            'interface_default',
            'interface_recognized',
          ],
        ],
        [
          'hardware_masks',
          [
            'hardware_invert6',
            'hardware_intersect6',
            'hardware_union6',
            'hardware_manufacturer6',
            'hardware_invert8',
            'hardware_intersect8',
            'hardware_union8',
            'hardware_manufacturer8',
            'hardware_modified8',
          ],
        ],
        [
          'hardware_conversions',
          [
            'hardware_extend',
            'hardware_shorten',
            'hardware_case_short',
            'hardware_case_extended',
            'hardware_default_short',
            'hardware_default_extended',
          ],
        ],
        [
          'hardware_imports',
          [
            'hardware_parse_short',
            'hardware_parse_extended',
            'hardware_parse_varchar_short',
            'hardware_parse_varchar_extended',
          ],
        ],
        [
          'hardware_outputs',
          [
            'hardware_text6',
            'hardware_text8',
            'hardware_wire6',
            'hardware_wire8',
            'hardware_hash6',
            'hardware_hash8',
            'hardware_seed6',
            'hardware_seed8',
            'hardware_zero6',
            'hardware_zero8',
            'hardware_output_case',
            'hardware_output_default',
          ],
        ],
        ['network_resizes', ['resize_address', 'resize_subnet']],
        ['network_filters', ['filter_complement', 'filter_intersection', 'filter_union']],
        [
          'network_priorities',
          ['priority_comparison', 'priority_larger', 'priority_smaller', 'priority_selected'],
        ],
      ] as const) {
        for (const name of names) {
          const identity = `world_015_network_access.${table}.${name}`
          const measured = coverage.get(identity)!
          expect(measured.true, identity).toBeGreaterThan(0)
          expect(measured.false, identity).toBeGreaterThan(0)
          expect(measured.null, identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        }
      }
      for (const [table, names] of [
        [
          'hardware_conversions',
          ['hardware_shorten', 'hardware_case_short', 'hardware_default_short'],
        ],
        [
          'hardware_imports',
          [
            'hardware_parse_short',
            'hardware_parse_extended',
            'hardware_parse_varchar_short',
            'hardware_parse_varchar_extended',
          ],
        ],
      ] as const)
        for (const name of names) {
          const identity = `world_015_network_access.${table}.${name}`
          expect(coverage.get(identity)!.error, identity).toBeGreaterThan(0)
          expect(coverage.get(identity)!.true, identity).toBeGreaterThan(0)
        }
      for (const name of [
        'import_address_parsed',
        'import_network_parsed',
        'allocation_shifted',
        'allocation_shifted_reverse',
        'allocation_restored',
        'allocation_distance',
      ]) {
        const table = name.startsWith('import_') ? 'network_imports' : 'network_allocations'
        const identity = `world_015_network_access.${table}.${name}`
        expect(coverage.get(identity)!.error, identity).toBeGreaterThan(0)
      }
      for (const [table, name] of [
        ['network_plans', 'plan_combined'],
        ['network_resizes', 'resize_address'],
        ['network_resizes', 'resize_subnet'],
        ['network_filters', 'filter_intersection'],
        ['network_filters', 'filter_union'],
      ]) {
        const identity = `world_015_network_access.${table}.${name}`
        expect(coverage.get(identity)!.error, identity).toBeGreaterThan(0)
      }
      for (const name of [
        'identifier_nonzero',
        'identifier_range',
        'identifier_default',
        'identifier_selected',
        'identifier_allowed',
        'identifier_text',
        'identifier_comparison',
      ]) {
        const identity = `world_016_device_identifiers.device_identifiers.${name}`
        const measured = coverage.get(identity)!
        expect(measured.true, identity).toBeGreaterThan(0)
        expect(measured.false, identity).toBeGreaterThan(0)
        expect(measured.null, identity).toBeGreaterThan(0)
        // uuid_cmp of two different identifiers is memcmp's result, whose magnitude the server's
        // build decides.
        if (name === 'identifier_comparison')
          expect(measured.unknown, identity).toBeGreaterThan(listedDeferrals(identity))
        else expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      for (const name of [
        'import_parsed',
        'import_legacy',
        'import_lazy',
        'import_selected',
        'import_default',
      ]) {
        const identity = `world_016_device_identifiers.identifier_imports.${name}`
        const measured = coverage.get(identity)!
        expect(measured.true, identity).toBeGreaterThan(0)
        expect(measured.error, identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      for (const name of [
        'fingerprint_wire',
        'fingerprint_hash',
        'fingerprint_seeded',
        'fingerprint_zero',
        'fingerprint_version',
        'fingerprint_parsed_hash',
        'fingerprint_parsed_wire',
        'fingerprint_parsed_version',
        'fingerprint_lazy_parse',
      ]) {
        const identity = `world_016_device_identifiers.identifier_fingerprints.${name}`
        const measured = coverage.get(identity)!
        expect(measured.true, identity).toBeGreaterThan(0)
        expect(measured.false, identity).toBeGreaterThan(0)
        expect(measured.null, identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      for (const name of ['fingerprint_version_null', 'fingerprint_version_default']) {
        const identity = `world_016_device_identifiers.identifier_fingerprints.${name}`
        const measured = coverage.get(identity)!
        expect(measured.true, identity).toBeGreaterThan(0)
        expect(measured.false, identity).toBeGreaterThan(0)
        expect(measured.null, identity).toBe(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      for (const name of [
        'fingerprint_parsed_hash',
        'fingerprint_parsed_wire',
        'fingerprint_parsed_version',
        'fingerprint_lazy_parse',
      ]) {
        const identity = `world_016_device_identifiers.identifier_fingerprints.${name}`
        expect(coverage.get(identity)!.error, identity).toBeGreaterThan(0)
      }
      for (const name of [
        'event_recorded',
        'event_window',
        'event_selected',
        'event_parsed',
        'event_lazy_parse',
      ]) {
        const identity = `world_016_device_identifiers.identifier_events.${name}`
        const measured = coverage.get(identity)!
        expect(measured.true, identity).toBeGreaterThan(0)
        expect(measured.false, identity).toBeGreaterThan(0)
        expect(measured.null, identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      for (const name of ['event_timestamp_null', 'event_timestamp_default']) {
        const identity = `world_016_device_identifiers.identifier_events.${name}`
        const measured = coverage.get(identity)!
        expect(measured.true, identity).toBeGreaterThan(0)
        expect(measured.false, identity).toBeGreaterThan(0)
        expect(measured.null, identity).toBe(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      for (const name of ['event_parsed', 'event_lazy_parse']) {
        const identity = `world_016_device_identifiers.identifier_events.${name}`
        expect(coverage.get(identity)!.error, identity).toBeGreaterThan(0)
      }
      for (const [table, names] of [
        [
          'mask_profiles',
          [
            'profile_width',
            'profile_length',
            'profile_octets',
            'profile_recorded',
            'profile_range',
            'profile_comparison',
          ],
        ],
        [
          'device_mask_rules',
          [
            'rule_default',
            'rule_selected',
            'rule_membership',
            'rule_window',
            'rule_comparison',
            'rule_width',
            'rule_length',
            'rule_octets',
          ],
        ],
        [
          'mask_snapshots',
          [
            'snapshot_equal',
            'snapshot_case',
            'snapshot_reverse_case',
            'snapshot_default',
            'snapshot_recognized',
            'snapshot_allowed',
            'snapshot_empty',
          ],
        ],
      ] as const) {
        for (const name of names) {
          const identity = `world_017_feature_masks.${table}.${name}`
          const measured = coverage.get(identity)!
          expect(measured.true, identity).toBeGreaterThan(0)
          expect(measured.false, identity).toBeGreaterThan(0)
          expect(measured.null, identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        }
      }
      for (const name of [
        'patch_combination',
        'patch_direct_combination',
        'patch_read',
        'patch_write',
        'patch_flexible_read',
        'patch_flexible_write',
        'patch_selected',
        'patch_default',
      ]) {
        const identity = `world_017_feature_masks.mask_patches.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        if (!name.includes('combination')) expect(measured.error, identity).toBeGreaterThan(0)
      }
      for (const name of [
        'window_fixed',
        'window_flexible',
        'window_direct',
        'window_suffix',
        'window_flexible_suffix',
        'window_selected',
        'window_default',
      ]) {
        const identity = `world_017_feature_masks.mask_windows.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        if (!name.includes('suffix')) expect(measured.error, identity).toBeGreaterThan(0)
      }
      for (const name of [
        'overlay_fixed',
        'overlay_flexible',
        'overlay_direct',
        'overlay_omitted',
        'overlay_flexible_omitted',
        'overlay_selected',
        'overlay_default',
      ]) {
        const identity = `world_017_feature_masks.mask_overlays.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null', 'error'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      const skippedOverlay = caseResults.find(
        (row) => row.name === '017_feature_masks/mask_overlay_skips_invalid_start',
      )!
      for (const check of skippedOverlay.checks)
        expect(check.result).toEqual({ certain: true, value: true })
      const defaultedOverlay = caseResults.find(
        (row) => row.name === '017_feature_masks/mask_overlay_known_default_skips_overflow',
      )!
      expect(
        defaultedOverlay.checks.find((check) => check.constraint === 'overlay_default')!.result,
      ).toEqual({ certain: true, value: true })
      expect(
        defaultedOverlay.checks.find((check) => check.constraint === 'overlay_fixed')!.result.error,
      ).toBe('22003')
      for (const name of [
        'search_fixed',
        'search_flexible',
        'search_direct',
        'search_present',
        'search_selected',
        'search_default',
        'search_flexible_default',
      ]) {
        const identity = `world_017_feature_masks.mask_searches.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        expect(measured.error, identity).toBe(0)
      }
      const defaultedSearch = caseResults.find(
        (row) => row.name === '017_feature_masks/mask_search_default_skips_null_search',
      )!
      for (const check of defaultedSearch.checks)
        expect(check.result).toEqual({ certain: true, value: true })
      for (const name of [
        'count_fixed',
        'count_flexible',
        'count_direct',
        'count_small',
        'count_selected',
        'count_default',
        'count_flexible_default',
      ]) {
        const identity = `world_017_feature_masks.mask_counts.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        expect(measured.error, identity).toBe(0)
      }
      const defaultedCount = caseResults.find(
        (row) => row.name === '017_feature_masks/mask_count_default_skips_null_count',
      )!
      for (const check of defaultedCount.checks)
        expect(check.result).toEqual({ certain: true, value: true })
      for (const name of [
        'packet_fixed',
        'packet_flexible',
        'packet_relabel',
        'packet_selected',
        'packet_default',
        'packet_flexible_default',
      ]) {
        const identity = `world_017_feature_masks.mask_packets.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        expect(measured.error, identity).toBe(0)
      }
      const defaultedPacket = caseResults.find(
        (row) => row.name === '017_feature_masks/mask_packet_default_skips_null_mask',
      )!
      for (const check of defaultedPacket.checks)
        expect(check.result).toEqual({ certain: true, value: true })
      for (const name of [
        'payload_compare',
        'payload_less',
        'payload_less_equal',
        'payload_greater',
        'payload_greater_equal',
        'payload_larger',
        'payload_smaller',
        'payload_length',
        'payload_octets',
        'payload_bits',
        'payload_count',
        'payload_reversed',
        'payload_sent',
      ]) {
        const identity = `world_017_feature_masks.mask_payloads.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        expect(measured.error, identity).toBe(0)
      }
      for (const name of [
        'patch_byte_value',
        'patch_bit_value',
        'patch_byte_result',
        'patch_bit_result',
        'patch_preserves_byte',
        'patch_preserves_bit',
      ]) {
        const identity = `world_017_feature_masks.payload_patches.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'null', 'error'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        if (!name.startsWith('patch_preserves_'))
          expect(measured.false, identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      }
      const invalidBit = caseResults.find(
        (row) => row.name === '017_feature_masks/payload_patch_rejects_invalid_bit',
      )!
      expect(
        invalidBit.checks.find((check) => check.constraint === 'patch_bit_result')!.result.error,
      ).toBe('22023')
      const negativePosition = caseResults.find(
        (row) => row.name === '017_feature_masks/payload_patch_rejects_negative_positions',
      )!
      expect(
        negativePosition.checks.find((check) => check.constraint === 'patch_bit_result')!.result
          .error,
      ).toBe('2202E')
      for (const [table, names] of [
        [
          'payload_ranges',
          [
            'range_combination',
            'range_window',
            'range_window_alias',
            'range_suffix',
            'range_suffix_alias',
            'range_overlay',
            'range_default_overlay',
            'range_position',
            'range_trim',
            'range_left_trim',
            'range_right_trim',
          ],
        ],
        [
          'payload_scalar_wires',
          [
            'scalar_small_read',
            'scalar_integer_read',
            'scalar_bigint_read',
            'scalar_small_cast',
            'scalar_small_send',
            'scalar_integer_cast',
            'scalar_integer_send',
            'scalar_bigint_cast',
            'scalar_bigint_send',
            'scalar_boolean_send',
            'scalar_date_send',
            'scalar_timestamp_send',
            'scalar_instant_send',
          ],
        ],
        ['payload_hashes', ['digest_hash', 'digest_seeded', 'digest_crc', 'digest_crc_c']],
        [
          'payload_labels',
          ['label_code', 'label_varchar_code', 'label_fixed_code', 'label_trimmed'],
        ],
        [
          'payload_encodings',
          [
            'encoding_text',
            'encoding_bytes',
            'encoding_roundtrip',
            'encoding_selected',
            'encoding_default',
          ],
        ],
        [
          'payload_crypto',
          [
            'crypto_md5',
            'crypto_text_md5',
            'crypto_sha224',
            'crypto_sha256',
            'crypto_sha384',
            'crypto_sha512',
          ],
        ],
        [
          'payload_patterns',
          [
            'pattern_match',
            'pattern_not_match',
            'pattern_escaped_match',
            'pattern_escape_record',
            'pattern_selected',
            'pattern_default',
          ],
        ],
        [
          'payload_decimal_records',
          ['decimal_wire_record', 'decimal_wire_selected', 'decimal_wire_default'],
        ],
        [
          'payload_text_inputs',
          [
            'input_text_bytes',
            'input_direct_bytes',
            'input_varying_bytes',
            'input_fixed_bytes',
            'input_selected',
            'input_default',
          ],
        ],
      ] as const) {
        for (const name of names) {
          const identity = `world_017_feature_masks.${table}.${name}`
          const measured = coverage.get(identity)!
          for (const kind of ['true', 'false', 'null'] as const)
            expect(measured[kind], identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        }
      }
      for (const name of [
        'range_window',
        'range_window_alias',
        'range_overlay',
        'range_default_overlay',
      ])
        expect(
          coverage.get(`world_017_feature_masks.payload_ranges.${name}`)!.error,
          name,
        ).toBeGreaterThan(0)
      for (const name of ['scalar_small_read', 'scalar_integer_read', 'scalar_bigint_read'])
        expect(
          coverage.get(`world_017_feature_masks.payload_scalar_wires.${name}`)!.error,
          name,
        ).toBeGreaterThan(0)
      const signedSmall = caseResults.find(
        (row) => row.name === '017_feature_masks/payload_scalar_signed_small_unsigned_larger',
      )!
      for (const check of signedSmall.checks)
        expect(check.result).toEqual({ certain: true, value: true })
      const substringErrors = caseResults.flatMap((row) =>
        row.name.startsWith('017_feature_masks/')
          ? row.checks.filter((check) => check.result.error === '22011')
          : [],
      )
      expect(substringErrors.length).toBeGreaterThan(0)
      for (const check of substringErrors)
        expect(check.message).toBe('negative substring length not allowed')
      const escapeErrors = caseResults.flatMap((row) =>
        row.name.startsWith('017_feature_masks/')
          ? row.checks.filter((check) => check.result.error === '22025')
          : [],
      )
      expect(escapeErrors.length).toBeGreaterThan(0)
      // PostgreSQL's 22025 messages for LIKE's escape: like_match.c and the ESCAPE clause.
      for (const check of escapeErrors)
        expect(check.message).toMatch(
          /^(?:LIKE pattern must not end with escape character|invalid escape string)$/u,
        )
      const skippedInput = caseResults.find(
        (row) => row.name === '017_feature_masks/binary_text_input_skips_invalid_default',
      )!
      for (const name of ['input_selected', 'input_default'])
        expect(skippedInput.checks.find((check) => check.constraint === name)!.result).toEqual({
          certain: true,
          value: true,
        })
      const skippedSubstring = caseResults.find(
        (row) => row.name === '017_feature_masks/mask_window_skips_negative_length',
      )!
      for (const check of skippedSubstring.checks)
        expect(check.result).toEqual({ certain: true, value: true })
      const defaultedSubstring = caseResults.find(
        (row) => row.name === '017_feature_masks/mask_window_known_default_skips_negative_length',
      )!
      expect(
        defaultedSubstring.checks.find((check) => check.constraint === 'window_default')!.result,
      ).toEqual({ certain: true, value: true })
      expect(
        defaultedSubstring.checks.find((check) => check.constraint === 'window_fixed')!.result
          .error,
      ).toBe('22011')
      const indexErrors = caseResults.flatMap((row) =>
        row.name.startsWith('017_feature_masks/')
          ? row.checks
              .filter((check) => check.result.error === '2202E')
              .map((check) => ({ relation: row.relation, check }))
          : [],
      )
      expect(indexErrors.length).toBeGreaterThan(0)
      // get_bit and set_bit's messages: varbit.c's for the bit strings of mask_patches,
      // varlena.c's for the bytea of payload_patches.
      for (const { relation, check } of indexErrors)
        expect(check.message, `${relation}.${check.constraint}`).toMatch(
          relation === 'mask_patches'
            ? /^bit index -?\d+ out of valid range \(0\.\.-?\d+\)$/u
            : /^index -?\d+ out of valid range, 0\.\.-?\d+$/u,
        )
      expect(new Set(indexErrors.map(({ relation }) => relation))).toEqual(
        new Set(['mask_patches', 'payload_patches']),
      )
      const orderedErrors = caseResults.find(
        (row) => row.name === '017_feature_masks/mask_patch_checks_index_before_replacement',
      )!
      for (const name of ['patch_write', 'patch_selected', 'patch_default'])
        expect(orderedErrors.checks.find((check) => check.constraint === name)!.result.error).toBe(
          '2202E',
        )
      for (const name of [
        'encoding_integer',
        'encoding_bigint',
        'encoding_decode_integer',
        'encoding_decode_bigint',
        'encoding_low_bit',
        'encoding_selected',
        'encoding_default',
        'encoding_direct',
      ]) {
        const identity = `world_017_feature_masks.mask_encodings.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        if (
          [
            'encoding_decode_integer',
            'encoding_decode_bigint',
            'encoding_selected',
            'encoding_default',
          ].includes(name)
        ) {
          expect(measured.error, identity).toBeGreaterThan(0)
          const errors = caseResults.flatMap((row) =>
            row.name.startsWith('017_feature_masks/')
              ? row.checks.filter(
                  (check) => check.constraint === name && check.result.error === '22003',
                )
              : [],
          )
          expect(errors.length, identity).toBeGreaterThan(0)
          // bittoint4's and bittoint8's messages.
          for (const check of errors)
            expect(check.message).toBe(
              name === 'encoding_decode_bigint' ? 'bigint out of range' : 'integer out of range',
            )
        }
      }
      for (const name of [
        'import_fixed',
        'import_varying',
        'import_varchar',
        'import_resize',
        'import_maximum',
        'import_output',
        'import_selected',
        'import_default',
        'import_fixed_assignment',
        'import_varying_assignment',
      ]) {
        const identity = `world_017_feature_masks.mask_imports.${name}`
        const measured = coverage.get(identity)!
        for (const kind of ['true', 'false', 'null'] as const)
          expect(measured[kind], identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        if (
          [
            'import_fixed',
            'import_varying',
            'import_varchar',
            'import_selected',
            'import_default',
            'import_fixed_assignment',
            'import_varying_assignment',
          ].includes(name)
        )
          expect(measured.error, identity).toBeGreaterThan(0)
      }
      const truncationErrors = caseResults.flatMap((row) =>
        row.name.startsWith('017_feature_masks/')
          ? row.checks.filter(
              (check) =>
                check.constraint === 'import_varying_assignment' && check.result.error === '22001',
            )
          : [],
      )
      expect(truncationErrors.length).toBeGreaterThan(0)
      for (const check of truncationErrors)
        expect(check.message).toMatch(/^bit string too long for type bit varying\(\d+\)$/u)
      for (const name of [
        'transform_intersection',
        'transform_union',
        'transform_exclusive',
        'transform_complement',
        'transform_left',
        'transform_right',
        'transform_selected',
        'transform_default',
        'transform_direct',
      ]) {
        const identity = `world_017_feature_masks.mask_transforms.${name}`
        const measured = coverage.get(identity)!
        expect(measured.true, identity).toBeGreaterThan(0)
        expect(measured.false, identity).toBeGreaterThan(0)
        expect(measured.null, identity).toBeGreaterThan(0)
        expect(measured.unknown, identity).toBe(listedDeferrals(identity))
        if (['transform_selected', 'transform_default', 'transform_direct'].includes(name)) {
          expect(measured.error, identity).toBeGreaterThan(0)
          let describedErrors = 0
          for (const row of caseResults) {
            if (!row.name.startsWith('017_feature_masks/')) continue
            for (const check of row.checks) {
              if (check.constraint !== name || check.result.error !== '22026') continue
              expect(check.message).toBe(
                name === 'transform_direct'
                  ? 'cannot XOR bit strings of different sizes'
                  : 'cannot AND bit strings of different sizes',
              )
              describedErrors++
            }
          }
          expect(describedErrors, identity).toBeGreaterThan(0)
        }
      }
      const recognizedMask = coverage.get(
        'world_017_feature_masks.device_mask_rules.rule_recognized',
      )!
      expect(recognizedMask.true).toBeGreaterThan(0)
      expect(recognizedMask.false).toBeGreaterThan(0)
      expect(recognizedMask.null).toBe(0)
      expect(recognizedMask.unknown).toBe(0)
      for (const [table, count] of [
        ['label_character_sizes', 9],
        ['label_binary_order', 18],
        ['cleaned_label_records', 6],
        ['label_casing_records', 4],
        ['label_fingerprints', 6],
        ['label_previews', 8],
        ['label_builder_records', 12],
        ['label_edit_records', 13],
        ['label_format_records', 12],
        ['label_literal_records', 2],
        ['label_storage_records', 2],
        ['label_pattern_records', 14],
        ['label_regex_records', 19],
        ['label_count_records', 3],
        ['label_position_records', 6],
        ['label_extract_records', 5],
        ['label_replacement_records', 5],
        ['label_pattern_conversions', 2],
      ] as const) {
        const prefix = `world_013_label_registry.${table}.`
        const constraints = [...coverage.values()].filter((item) =>
          item.constraint.startsWith(prefix),
        )
        expect(constraints, table).toHaveLength(count)
        for (const measured of constraints) {
          for (const kind of ['true', 'false', 'null'] as const)
            expect(measured[kind], measured.constraint).toBeGreaterThan(0)
          expect(measured.unknown, measured.constraint).toBe(0)
        }
      }
      for (const name of ['label_size_bytes', 'label_size_limit']) {
        const identity = `world_013_label_registry.label_storage_records.${name}`
        expect(coverage.get(identity)!.error, identity).toBeGreaterThan(0)
        const states = new Set(
          caseResults.flatMap((row) =>
            row.name.startsWith('013_label_registry/')
              ? row.checks
                  .filter(
                    (check) => check.constraint === name && typeof check.result.error === 'string',
                  )
                  .map((check) => check.result.error)
              : [],
          ),
        )
        expect(states, identity).toEqual(new Set(['22003', '22023', '22P02']))
      }
      for (const name of ['lpad_2', 'lpad_3', 'rpad_2', 'rpad_3', 'repeat_2']) {
        for (const output of ['value', 'octets']) {
          const identity = `world_013_label_registry.label_builder_records.${name}_${output}`
          expect(coverage.get(identity)!.error, identity).toBeGreaterThan(0)
        }
      }
      for (const [table, count] of [
        ['shipment_fee_totals', 7],
        ['shipment_fee_fingerprints', 2],
        ['shipment_fee_window', 1],
        ['shipment_fee_bounds', 3],
        ['shipment_fee_quotients', 10],
        ['shipment_fee_common_units', 4],
        ['shipment_storage_sizes', 2],
        ['shipment_fee_histograms', 1],
        ['shipment_package_permutations', 3],
        ['shipment_package_dimensions', 4],
        ['shipment_fee_logarithms', 4],
        ['shipment_fee_log_bases', 4],
        ['shipment_fee_decimal_logs', 4],
        ['shipment_fee_exponentials', 4],
        ['shipment_fee_powers', 6],
      ] as const) {
        const checks = [...coverage].filter(([identity]) =>
          identity.startsWith(`world_014_shipment_defaults.${table}.`),
        )
        expect(checks).toHaveLength(count)
        for (const [identity, measured] of checks) {
          for (const state of ['true', 'false', 'null'] as const)
            expect(measured[state], identity).toBeGreaterThan(0)
          expect(measured.unknown, identity).toBe(listedDeferrals(identity))
          if (
            table === 'shipment_fee_window' ||
            table === 'shipment_fee_bounds' ||
            table === 'shipment_fee_quotients' ||
            table === 'shipment_fee_histograms' ||
            table === 'shipment_package_permutations' ||
            table === 'shipment_package_dimensions' ||
            table === 'shipment_fee_logarithms' ||
            table === 'shipment_fee_log_bases' ||
            table === 'shipment_fee_decimal_logs' ||
            table === 'shipment_fee_exponentials' ||
            table === 'shipment_fee_powers' ||
            [
              'fee_sum',
              'fee_product',
              'fee_sum_scale',
              'fee_product_scale',
              'fee_product_wire',
              'fee_multiple',
              'fee_multiple_wire',
            ].includes(identity.split('.').at(-1)!)
          )
            expect(measured.error, identity).toBeGreaterThan(0)
        }
      }
    }
    const constraints = [...coverage.values()].sort((left, right) =>
      left.constraint.localeCompare(right.constraint),
    )
    for (const identity of [
      'world_001_shipping.carriers.carrier_weight_band',
      'world_001_shipping.shipments.shipment_billed_covers_declared',
      'world_001_shipping.shipment_legs.leg_distance_and_surcharge_sane',
      'world_006_marketplace_settlement.charges.charge_amounts_sane',
      'world_006_marketplace_settlement.ledger_entries.ledger_amount_direction',
      'world_006_marketplace_settlement.payout_batches.payout_amount_sane',
      'world_010_lab_calibration.observations.observation_sequence',
      'world_010_lab_calibration.observations.observation_reading_state',
      'world_010_lab_calibration.review_audits.audit_values',
      'world_012_package_capacity.warehouse_count_conversions.recorded_unit_count',
      'world_012_package_capacity.warehouse_count_conversions.archived_unit_count',
      'world_012_package_capacity.warehouse_count_conversions.archived_integer_count',
    ]) {
      if (scoped && !coverage.has(identity)) continue
      const measured = coverage.get(identity)!
      expect(measured.unknown, identity).toBe(listedDeferrals(identity))
      expect(measured.true, identity).toBeGreaterThan(0)
      expect(measured.false, identity).toBeGreaterThan(0)
    }
    const definiteConstraints = constraints.filter(
      (item) => item.true + item.false + item.null + item.error > 0,
    )
    const corpus = catalogCheckGroups(
      catalog.tables,
      catalog.domains,
      [],
      catalog.enums,
      catalog.rangeTypes,
    ).flatMap((group) =>
      group.checks.map(({ plan }) => ({
        constraint: `${group.source.schema}.${group.source.name}.${plan.name}`,
      })),
    )
    const unexercised = corpus
      .filter((item) => !coverage.has(item.constraint))
      .map((item) => item.constraint)
      .sort()
    const summary = {
      inserts: cases.length,
      corpusConstraints: corpus.length,
      exercisedConstraints: constraints.length,
      definiteConstraints: definiteConstraints.length,
      alwaysDefiniteInTestedRows: definiteConstraints.filter(
        (item) => item.unknown + item.unimplemented === 0,
      ).length,
      partiallyDefiniteInTestedRows: definiteConstraints.filter(
        (item) => item.unknown + item.unimplemented > 0,
      ).length,
      alwaysUnknownInTestedRows: constraints.length - definiteConstraints.length,
      unexercisedConstraints: unexercised.length,
      constraintsWithTrueAndFalse: constraints.filter((item) => item.true > 0 && item.false > 0)
        .length,
      true: constraints.reduce((sum, item) => sum + item.true, 0),
      false: constraints.reduce((sum, item) => sum + item.false, 0),
      null: constraints.reduce((sum, item) => sum + item.null, 0),
      error: constraints.reduce((sum, item) => sum + item.error, 0),
      unknown: constraints.reduce((sum, item) => sum + item.unknown, 0),
      unimplemented: constraints.reduce((sum, item) => sum + item.unimplemented, 0),
      postgres: {
        true: constraints.reduce((sum, item) => sum + item.postgres.true, 0),
        false: constraints.reduce((sum, item) => sum + item.postgres.false, 0),
        null: constraints.reduce((sum, item) => sum + item.postgres.null, 0),
        error: constraints.reduce((sum, item) => sum + item.postgres.error, 0),
      },
      databaseRejections,
      localRejections,
    }
    const worldStats = worlds.map((world) => {
      const checks = constraints.filter((item) => item.constraint.startsWith(world.schema + '.'))
      return {
        world: world.name,
        inserts: cases.filter((item) => item.schema === world.schema).length,
        exercised: checks.length,
        definite: checks.filter((item) => item.true + item.false + item.null + item.error > 0)
          .length,
        true: checks.reduce((sum, item) => sum + item.true, 0),
        false: checks.reduce((sum, item) => sum + item.false, 0),
        null: checks.reduce((sum, item) => sum + item.null, 0),
        error: checks.reduce((sum, item) => sum + item.error, 0),
        unknown: checks.reduce((sum, item) => sum + item.unknown, 0),
        unimplemented: checks.reduce((sum, item) => sum + item.unimplemented, 0),
      }
    })
    if (scoped)
      for (const measured of constraints) {
        if (
          !worlds.some(
            (world) =>
              checkWorlds.has(world.name) && measured.constraint.startsWith(world.schema + '.'),
          )
        )
          continue
        if (
          catalogDependentChecks.has(measured.constraint) ||
          buildDependentChecks.has(measured.constraint)
        )
          continue
        expect(measured.unknown, measured.constraint).toBe(
          listedDeferrals(measured.constraint) +
            [...declaredValueContextCases.values()].filter((name) => name === measured.constraint)
              .length +
            [...xmlOptionCases.values()].filter((name) => name === measured.constraint).length,
        )
      }
    for (const name of checkWorlds) {
      const outcomes = caseResults.filter((item) => item.name.startsWith(name + '/'))
      expect(
        outcomes.some((item) => item.database.accepted),
        `${name}: needs an accepted INSERT`,
      ).toBe(true)
      expect(
        outcomes.some((item) => !item.database.accepted),
        `${name}: needs a rejected INSERT`,
      ).toBe(true)
    }
    expect(await worldSourceDigest(worldsRoot), 'World inputs changed during evaluation').toBe(
      sourceDigest,
    )
    await mkdir(reportDirectory, { recursive: true })
    await writeFile(
      join(reportDirectory, 'report.json'),
      JSON.stringify(
        {
          sourceDigest,
          executionContext,
          scope: worldsOverride
            ? { kind: 'explored-worlds', directory: worldsDirectory }
            : selectedWorldNames
              ? { kind: 'selected-worlds', worlds: worlds.map((world) => world.name) }
              : { kind: 'full-corpus' },
          summary,
          worlds: worldStats,
          constraints,
          unexercised,
          cases: caseResults,
        },
        null,
        2,
      ) + '\n',
    )
    console.table(worldStats)
    console.info('Detailed CHECK results:', join(reportDirectory, 'report.json'))
    // Which path each case took, and why a case has no exact public value.
    const internalReasons: Record<string, number> = {}
    for (const { reason } of internalCases.values())
      internalReasons[reason] = (internalReasons[reason] ?? 0) + 1
    await writeFile(
      join(reportDirectory, 'public-values.json'),
      JSON.stringify(
        {
          publicCases: publicCases.length,
          internalCases: internalCases.size,
          internalReasons,
          cases: Object.fromEntries(internalCases),
          inexactInputs: Object.fromEntries(inexactInputs),
          publicFailures: Object.fromEntries(publicFailures),
          publicDeferrals: Object.fromEntries(publicDeferrals),
          entryOnlyInputs: Object.fromEntries(entryOnlyInputs),
        },
        null,
        2,
      ) + '\n',
    )
    console.info(
      `CHECK inputs: ${publicCases.length} cases through the public API and the evaluator entries, ${internalCases.size} through the entries only, ${entryOnlyInputs.size} public cases whose entries take some evaluator values for Go, ${publicDeferrals.size} constraints the public API defers where the entries decide:`,
      internalReasons,
      join(reportDirectory, 'public-values.json'),
    )
    expect(publicCases.length + internalCases.size).toBe(cases.length)
    // Every value here is the server's own output, which the public API must accept.
    expect(Object.fromEntries(publicFailures)).toEqual({})
    console.info(
      `World CHECK parity: ${cases.length} INSERT cases, ${definiteConstraints.length} distinct constraints with definite results, ${definite} definite CHECK comparisons, ${unknownComparisons} Unknown CHECK results; ${localRejections} of ${databaseRejections} database rejections detected locally; Go and TypeScript agree.`,
    )
  })
})

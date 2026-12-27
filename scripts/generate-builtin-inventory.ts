import { readFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { format } from 'prettier'
import {
  callableIdentity,
  readBtreeInRange,
  readBuiltinCatalog,
} from '../src/postgres/builtins/catalog.js'
import { readBuiltinTypeComparisons } from '../src/postgres/builtins/type-comparisons.js'
import { builtinDomain, domainExportName } from '../src/postgres/builtins/taxonomy.js'
import type { BuiltinCallable, BuiltinDomain } from '../src/postgres/builtins/taxonomy.js'

const check = process.argv.includes('--check')
const directory = new URL('../src/postgres/builtins/', import.meta.url)
const pg = await PGlite.create()
try {
  const catalog = await readBuiltinCatalog(pg)
  if (Math.floor(catalog.serverVersion / 10000) !== 18) {
    throw new Error(`Expected PostgreSQL 18, received ${catalog.serverVersion}`)
  }
  const typeNames: Record<string, string> = {}
  for (const { metadata, signature } of catalog.functions) {
    metadata.args.forEach((type, index) => {
      typeNames[type] = signature.args[index]!
    })
    typeNames[metadata.result] = signature.returns
  }
  for (const { metadata, signature } of catalog.operators) {
    if (metadata.left !== null) typeNames[metadata.left] = signature.leftType!
    if (metadata.right !== null) typeNames[metadata.right] = signature.rightType!
    typeNames[metadata.result] = signature.returns
  }
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const sources = new Map<string, string>()
  const typeComparisons = await readBuiltinTypeComparisons(pg)
  const callableIds = new Set(
    [...catalog.functions, ...catalog.operators].map(({ metadata }) => callableIdentity(metadata)),
  )
  const rangeNames = new Set<string>()
  for (const range of catalog.rangeTypes) {
    for (const identity of [range.identity, range.multirange]) {
      if (rangeNames.has(identity)) throw new Error(`Duplicate range identity: ${identity}`)
      rangeNames.add(identity)
    }
    for (const identity of [range.comparator, range.canonical, range.subtypeDiff])
      if (identity !== null && !callableIds.has(identity))
        throw new Error(`Range support references an absent callable: ${identity}`)
  }
  sources.set(
    'type-ranges.generated.ts',
    `export const PG18_RANGE_TYPES = ${JSON.stringify(Object.fromEntries(catalog.rangeTypes.map((range) => [range.identity, range])))} as const`,
  )
  const btreeKeys = new Set<string>()
  for (const comparison of typeComparisons)
    for (const signature of [
      comparison.equality,
      comparison.comparator,
      comparison.hash,
      comparison.hashExtended,
    ])
      if (signature !== null && !callableIds.has(signature))
        throw new Error(`Default type comparison references an absent callable: ${signature}`)
  sources.set(
    'type-comparisons.generated.ts',
    `export const PG18_TYPE_COMPARISONS = ${JSON.stringify(Object.fromEntries(typeComparisons.map((entry) => [entry.identity, entry])))} as const`,
  )
  const ioKeys = new Set<string>()
  for (const io of catalog.typeIO) {
    if (ioKeys.has(io.identity)) throw new Error(`Duplicate type I/O identity: ${io.identity}`)
    ioKeys.add(io.identity)
    for (const identity of [io.input, io.output, io.send, io.receive, io.modifierInput])
      if (identity !== null && !callableIds.has(identity))
        throw new Error(`Type I/O references an absent callable: ${identity}`)
  }
  sources.set(
    'type-io.generated.ts',
    `export const PG18_TYPE_IO = ${JSON.stringify(Object.fromEntries(catalog.typeIO.map((io) => [io.identity, io] as const).sort(([a], [b]) => compare(a, b))))} as const`,
  )
  for (const comparison of catalog.btreeComparisons) {
    const key = JSON.stringify([comparison.operator, comparison.family, comparison.strategy])
    if (btreeKeys.has(key)) throw new Error(`Duplicate B-tree comparison: ${key}`)
    btreeKeys.add(key)
    if (
      !callableIds.has(comparison.operator) ||
      (comparison.comparator !== null && !callableIds.has(comparison.comparator))
    )
      throw new Error(`B-tree comparison references an absent callable: ${key}`)
  }
  const hashKeys = new Set<string>()
  for (const comparison of catalog.hashComparisons) {
    const key = JSON.stringify([comparison.operator, comparison.family])
    if (hashKeys.has(key)) throw new Error(`Duplicate hash comparison: ${key}`)
    hashKeys.add(key)
    for (const identity of [comparison.operator, comparison.leftHash, comparison.rightHash])
      if (identity !== null && !callableIds.has(identity))
        throw new Error(`Hash comparison references an absent callable: ${key}`)
  }
  sources.set(
    'hash-comparisons.generated.ts',
    `export const PG18_HASH_COMPARISONS = ${JSON.stringify(catalog.hashComparisons)} as const`,
  )
  for (const { metadata } of catalog.operators)
    if (metadata.negator !== null && !callableIds.has(metadata.negator))
      throw new Error(`Operator negator is absent from the inventory: ${metadata.negator}`)
  const sqlKeys = new Set<string>()
  for (const routine of catalog.sqlFunctions) {
    if (sqlKeys.has(routine.identity))
      throw new Error(`Duplicate SQL function identity: ${routine.identity}`)
    sqlKeys.add(routine.identity)
    if (!callableIds.has(routine.identity))
      throw new Error(`SQL function is absent from the inventory: ${routine.identity}`)
  }
  for (const { metadata } of catalog.functions)
    if (metadata.plannerSupport !== undefined && !callableIds.has(metadata.plannerSupport))
      throw new Error(
        `Planner support function is absent from the inventory: ${metadata.plannerSupport}`,
      )
  for (const { metadata } of catalog.functions)
    if (metadata.sqlBody && !sqlKeys.has(callableIdentity(metadata)))
      throw new Error(`SQL function body was not read: ${callableIdentity(metadata)}`)
  sources.set(
    'sql-functions.generated.ts',
    `export const PG18_SQL_FUNCTIONS = ${JSON.stringify(Object.fromEntries(catalog.sqlFunctions.map((routine) => [routine.identity, routine])))} as const`,
  )
  sources.set(
    'btree-comparisons.generated.ts',
    `export const PG18_BTREE_COMPARISONS = ${JSON.stringify(catalog.btreeComparisons)} as const`,
  )
  const inRange = await readBtreeInRange(pg)
  for (const entry of inRange)
    for (const { support } of entry.inRange)
      if (!callableIds.has(support))
        throw new Error(`An in_range support function is absent from the inventory: ${support}`)
  sources.set(
    'btree-in-range.generated.ts',
    `export const PG18_BTREE_IN_RANGE = ${JSON.stringify(Object.fromEntries(inRange.map((entry) => [entry.opclass, entry])))} as const`,
  )
  sources.set(
    'type-resolution.generated.ts',
    `export const PG18_TYPE_RESOLUTION = ${JSON.stringify(Object.fromEntries(catalog.types.map((type) => [type.identity, type] as const).sort(([a], [b]) => compare(a, b))))} as const`,
  )
  const casts = new Map<string, (typeof catalog.casts)[number]>()
  for (const cast of catalog.casts) {
    const key = JSON.stringify([cast.source, cast.target])
    if (casts.has(key)) throw new Error(`Duplicate cast identity: ${key}`)
    if (
      cast.implementation !== null &&
      !catalog.functions.some(({ metadata }) => callableIdentity(metadata) === cast.implementation)
    )
      throw new Error(
        `Cast implementation is absent from the function inventory: ${cast.implementation}`,
      )
    casts.set(key, cast)
  }
  sources.set(
    'casts.generated.ts',
    `export const PG18_BUILTIN_CASTS = ${JSON.stringify(Object.fromEntries([...casts].sort(([a], [b]) => compare(a, b))))} as const`,
  )
  sources.set(
    'type-names.generated.ts',
    `export const PG18_TYPE_NAMES = ${JSON.stringify(Object.fromEntries(Object.entries(typeNames).sort(([a], [b]) => compare(a, b))))} as const`,
  )
  const groups = new Map<BuiltinDomain, Record<string, BuiltinCallable>>()
  const metadata: BuiltinCallable[] = [
    ...catalog.operators.map((row) => row.metadata),
    ...catalog.functions.map((row) => row.metadata),
  ]
  const seen = new Set<string>()
  for (const row of metadata.sort((a, b) => compare(callableIdentity(a), callableIdentity(b)))) {
    const key = callableIdentity(row)
    if (seen.has(key)) throw new Error(`Duplicate identity: ${key}`)
    seen.add(key)
    const domain = builtinDomain(row, typeNames)
    const entries = groups.get(domain) ?? {}
    entries[key] = row
    groups.set(domain, entries)
  }
  const domains = [...groups.keys()].sort(compare)
  for (const domain of domains) {
    sources.set(
      `${domain}.generated.ts`,
      `export const ${domainExportName(domain)} = ${JSON.stringify(groups.get(domain))} as const`,
    )
  }
  sources.set(
    'groups.generated.ts',
    `import type { BuiltinInventoryGroup } from './taxonomy.js'\n` +
      domains
        .map((domain) => `import { ${domainExportName(domain)} } from './${domain}.generated.js'`)
        .join('\n') +
      '\n' +
      `export const PG18_BUILTINS_VERSION = ${catalog.serverVersion} as const\n` +
      `export const PG18_BUILTIN_GROUPS: readonly BuiltinInventoryGroup[] = [\n` +
      domains
        .map((domain) => `{ domain: '${domain}', inventory: ${domainExportName(domain)} },`)
        .join('\n') +
      '\n]\n',
  )
  if (!check) await mkdir(directory, { recursive: true })
  for (const [name, source] of sources) {
    const marked = `// Generated by scripts/generate-builtin-inventory.ts from PostgreSQL's catalogs.\n${source}`
    const formatted = await format(marked, {
      parser: 'typescript',
      semi: false,
      singleQuote: true,
      trailingComma: 'all',
      printWidth: 100,
    })
    const path = new URL(name, directory)
    if (check) {
      if ((await readFile(path, 'utf8')) !== formatted) throw new Error(`Stale inventory: ${path}`)
    } else {
      await writeFile(path, formatted)
    }
  }
  for (const name of await readdir(directory)) {
    if (!name.endsWith('.generated.ts') || sources.has(name)) continue
    if (check) throw new Error(`Obsolete inventory: ${name}`)
    await rm(new URL(name, directory))
  }
} finally {
  await pg.close()
}

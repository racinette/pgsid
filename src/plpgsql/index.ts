import type { CatalogSnapshot, FunctionInfo } from '../catalog/types.js'
import { claimedOfFunction, together, type Contradiction } from '../query/claims.js'
import { functionOutputColumns } from '../query/function-columns.js'
import type { CheckCaseCatalog, NullabilityCatalog } from '../query/types.js'
import { routineSettings } from '../sql-semantics/sql-function-bodies.js'
import { analyseFunction, isAnalysed, readFunction, type ReadFunction } from './analysis.js'
import type { FunctionConclusions } from './conclusions.js'
import { BudgetExceeded } from './expressions.js'
import type { CreatedRelations } from './names.js'
import { plpgsqlParser } from './parser.js'
import { TypeReader } from './types.js'

export type { FunctionConclusions, Outcome, ReturnedColumn } from './conclusions.js'

interface Prepared {
  readonly read: ReadFunction
  readonly catalog: NullabilityCatalog
  readonly types: TypeReader
}

// Functions that call one another are read to this depth; one deeper answers nothing.
const MAXIMUM_CALLS = 40
const MAXIMUM_ROUNDS = 4

const returnsNothing = (read: ReadFunction, catalog: NullabilityCatalog): FunctionConclusions => ({
  columns: functionOutputColumns(catalog, read.fn, read.fn.name),
  outcomes: [],
  conditions: [],
})

const keyOf = (fn: FunctionInfo): string => `${fn.schema}.${fn.name}(${fn.argTypes})`

type Catalog = NullabilityCatalog & CheckCaseCatalog

/**
 * What each function of a snapshot returns by its PL/pgSQL body and by its notes, asked by function. `catalogOf` gives the
 * catalog in which names are read under a search path. `pastLimit` is told of each function that is
 * not followed to its end because that takes more work than one is given, and `contradicted` of
 * each whose body is against a note.
 */
export async function plpgsqlConclusions(
  snapshot: CatalogSnapshot,
  searchPath: readonly string[],
  catalogOf: (searchPath: readonly string[]) => Promise<Catalog>,
  pastLimit: (fn: FunctionInfo) => void,
  contradicted: (fn: FunctionInfo, contradiction: Contradiction) => void,
): Promise<(fn: FunctionInfo) => FunctionConclusions | null> {
  const analysed = snapshot.functions.filter(isAnalysed)
  if (analysed.length === 0 && !snapshot.functions.some((fn) => fn.claims)) return () => null

  const created = createdRelations(snapshot)
  const answers = new Map<string, FunctionConclusions | null>()
  const prepared = new Map<string, Prepared>()
  let running: { key: string; returns: FunctionConclusions; asked: boolean } | null = null
  let depth = 0
  let started = false

  const conclude = (key: string): FunctionConclusions | null => {
    if (running?.key === key) {
      running.asked = true
      return running.returns
    }
    const answer = answers.get(key)
    if (answer !== undefined) return answer
    const entry = prepared.get(key)
    if (!entry) return null
    const { read, catalog, types } = entry
    if (depth >= MAXIMUM_CALLS) {
      pastLimit(read.fn)
      return null
    }
    const analyse = () => analyseFunction(read, { snapshot, catalog, types, created })
    // A call the function makes to itself returns what the calls that end returned: none at first,
    // then what is concluded with that, until no more comes. A call back to it from another
    // function answers nothing.
    let conclusions: FunctionConclusions | null = null
    const outer = running
    depth++
    try {
      const own = { key, returns: returnsNothing(read, catalog), asked: false }
      running = own
      answers.set(key, null)
      for (let round = 0; round < MAXIMUM_ROUNDS; round++) {
        own.asked = false
        conclusions = analyse()
        if (!own.asked || !conclusions) break
        if (JSON.stringify(conclusions) === JSON.stringify(own.returns)) break
        own.returns = conclusions
        conclusions = null
        if (round === MAXIMUM_ROUNDS - 1) pastLimit(read.fn)
      }
    } catch (error) {
      if (!(error instanceof BudgetExceeded)) throw error
      conclusions = null
      pastLimit(read.fn)
    } finally {
      depth--
      running = outer
    }
    answers.set(key, conclusions)
    return conclusions
  }
  const known = new Map<string, FunctionConclusions | null>()
  const resolve = (fn: FunctionInfo): FunctionConclusions | null => {
    if (!fn.claims) return ofBody(fn)
    const key = keyOf(fn)
    const before = known.get(key)
    if (before !== undefined) return before
    const claims = claimedOfFunction(snapshot, base, fn)!
    // A function that calls itself is read with what its notes say of it.
    known.set(key, claims)
    const body = ofBody(fn)
    if (!body) return claims
    const alone = fn.claims.map((claim) => ({
      claim,
      conclusions: claimedOfFunction(snapshot, base, fn, [claim])!,
    }))
    const { conclusions, contradictions } = together(body, fn.strict, alone, claims)
    for (const contradiction of contradictions) contradicted(fn, contradiction)
    known.set(key, conclusions)
    return conclusions
  }
  const ofBody = (fn: FunctionInfo): FunctionConclusions | null => {
    if (fn.language !== 'plpgsql') return null
    if (!started) {
      // In the snapshot's order whoever asks first, so that an answer that depends on which of two
      // functions was read first is the same in every run.
      started = true
      for (const key of prepared.keys()) conclude(key)
    }
    return conclude(keyOf(fn))
  }

  const base = await catalogOf(searchPath)
  const catalogs = new Map<string, { catalog: NullabilityCatalog; types: TypeReader }>()
  const under = async (path: readonly string[]) => {
    const key = JSON.stringify(path)
    const known = catalogs.get(key)
    if (known) return known
    const catalog = Object.assign(Object.create(await catalogOf(path)) as NullabilityCatalog, {
      resolveFunctionConclusions: resolve,
    })
    const made = { catalog, types: new TypeReader(snapshot, path, catalog) }
    catalogs.set(key, made)
    return made
  }

  const parser = plpgsqlParser()
  for (const fn of analysed) {
    // The names of a body that changes the search path are found under more than one.
    if (/search_path/iu.test(fn.body ?? '')) continue
    const own = routineSettings(fn.config).searchPath
    if (own && own.schemas === null) continue
    const { catalog, types } = await under(own?.schemas ?? searchPath)
    const read = readFunction(fn, await parser, types)
    if (read) prepared.set(keyOf(fn), { read, catalog, types })
  }
  return resolve
}

const CREATED =
  /\bcreate\s+((?:(?:or\s+replace|global|local|temp|temporary|unlogged|recursive|materialized)\s+)*)(?:table|view)\s+(?:if\s+not\s+exists\s+)?((?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*)(?:\s*\.\s*(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*))?|)/giu
const SELECTED_INTO =
  /\binto\s+(?:temp|temporary)\s+(?:table\s+)?("(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*|)/giu

/**
 * The relations the bodies of a deployment's functions create while it runs, by name: what a body
 * reads under an unqualified name may be one of them and not the relation the catalog has. A
 * temporary one whose name is made at run time may have any name.
 */
export function createdRelations(snapshot: CatalogSnapshot): CreatedRelations {
  const names = new Set<string>()
  let any = false
  const add = (written: string, temporary: boolean) => {
    const last = written.split('.').at(-1)!.trim()
    if (last === '') any ||= temporary
    else
      names.add(last.startsWith('"') ? last.slice(1, -1).replaceAll('""', '"') : last.toLowerCase())
  }
  for (const { body } of snapshot.functions) {
    if (!body) continue
    for (const [, words, name] of body.matchAll(CREATED)) add(name!, /\btemp/iu.test(words!))
    for (const [, name] of body.matchAll(SELECTED_INTO)) add(name!, true)
  }
  return { has: (name) => any || names.has(name) }
}

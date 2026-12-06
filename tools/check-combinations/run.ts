import { fork, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import ts from 'typescript'
import { emptyTally, type Tally } from './batch.js'
import { operandForms } from './forms.js'
import { regressionExpressionNodes, nodeCoverage, type NodeCoverage } from './nodes.js'
import {
  buildSpace,
  described,
  readServerFacts,
  spaceBase,
  type ServerFacts,
  type Space,
} from './plan.js'
import { renderFixtures, renderReport, withSection } from './report.js'
import { prepareServer } from './server.js'
import { asking, groupFindings, shrink, wrongCases, type Shrunk } from './shrink.js'
import { batchesOf, kindOfCombination } from './space-questions.js'
import { tripleTable } from './triples.js'
import type { Doing, Done, Told } from './worker.js'

const unclassified = 'Unclassified case'
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const batchSize = 2000
const leavesAtMost = 220
// What one worker's process may hold, its server's memory included.
const memoryLimit = 3.6e9
const unendedAtMost = 3
const memoryExceeded = `${memoryLimit / 1e9} GB`

// What a result depends on: the evaluator with its assets, and the files a worker is made of.
export function treeFingerprint(): string {
  const hash = createHash('sha256')
  const read = (path: string): void => {
    hash.update(path).update(readFileSync(join(repository, path)))
  }
  const directory = (path: string): void => {
    for (const entry of readdirSync(join(repository, path), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    ))
      if (entry.isDirectory()) directory(join(path, entry.name))
      else read(join(path, entry.name))
  }
  for (const root of ['src', 'tools/check-transpiler/typescript']) directory(root)
  const tool = 'tools/check-combinations'
  const seen = new Set<string>()
  const visit = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    read(join(tool, file))
    const { importedFiles } = ts.preProcessFile(readFileSync(join(repository, tool, file), 'utf8'))
    for (const { fileName } of importedFiles)
      if (fileName.startsWith('./')) visit(fileName.slice(2).replace(/js$/u, 'ts'))
  }
  visit('worker.ts')
  // What makes the combinations of three steps, which are kept with the facts.
  visit('triples.ts')
  return hash.digest('hex').slice(0, 16)
}

const save = (path: string, value: unknown): void => {
  writeFileSync(path + '.part', JSON.stringify(value))
  renameSync(path + '.part', path)
}
const load = <Value>(path: string): Value => JSON.parse(readFileSync(path, 'utf8')) as Value

export function merge(tallies: readonly Tally[]): Tally {
  const total = emptyTally()
  for (const { counts, reasons, untaken, wrong } of tallies) {
    for (const [key, count] of Object.entries(counts))
      total.counts[key] = (total.counts[key] ?? 0) + count
    for (const [key, count] of Object.entries(reasons))
      total.reasons[key] = (total.reasons[key] ?? 0) + count
    for (const [key, count] of Object.entries(untaken))
      total.untaken[key] = (total.untaken[key] ?? 0) + count
    total.wrong.push(...wrong)
  }
  return total
}

type Task = { readonly batch: number; readonly positions: readonly number[] }

// A list one of whose combinations did not end, without it: where that is told, the one is over
// budget; else the lists that remain are smaller, until it is.
export function without(task: Task, doing: Pick<Doing, 'from' | 'to'>): Task[] {
  const from = Math.max(0, doing.from),
    to = Math.min(task.positions.length, doing.to)
  const middle = from + ((to - from) >> 1)
  return [
    [...task.positions.slice(0, from), ...task.positions.slice(to)],
    ...(to - from > 1
      ? [task.positions.slice(from, middle), task.positions.slice(middle, to)]
      : []),
  ].flatMap((positions) => (positions.length > 0 ? [{ batch: task.batch, positions }] : []))
}

class Worker {
  private child: ChildProcess | null = null
  private last = { count: -1, since: 0 }
  constructor(
    private readonly directory: string,
    private readonly name: string,
    // The operand forms asked, all of them where none are named.
    private readonly forms: readonly string[] | undefined,
  ) {}

  private get progressPath(): string {
    return join(this.directory, `progress-${this.name}`)
  }

  private start(): ChildProcess {
    return fork(
      fileURLToPath(new URL('./worker.ts', import.meta.url)),
      [join(this.directory, 'facts.json'), this.progressPath],
      {
        execArgv: ['--max-old-space-size=1800', '--import', 'tsx/esm'],
        cwd: repository,
        // What a process writes as it runs out of memory is told by its end.
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    )
  }

  private doing(): Doing | null {
    try {
      return load<Doing>(this.progressPath)
    } catch {
      return null
    }
  }

  // What has gone past its limit, if something has.
  private exceeded(child: ChildProcess): string | null {
    const doing = this.doing()
    if (doing === null) return null
    if (doing.count !== this.last.count) this.last = { count: doing.count, since: Date.now() }
    if (Date.now() - this.last.since > doing.seconds * 1000) return `${doing.seconds} s`
    let pages = 0
    try {
      pages = Number(readFileSync(`/proc/${child.pid}/statm`, 'utf8').split(' ')[1])
    } catch {
      return null
    }
    return pages * 4096 > memoryLimit ? memoryExceeded : null
  }

  async run(task: Task): Promise<{ done: Done } | { limit: string; doing: Doing }> {
    if (this.child === null) {
      this.child = this.start()
      await new Promise<void>((ready, failed) => {
        this.child!.once('message', () => ready())
        this.child!.once('exit', (code) => failed(new Error(`A worker did not start: ${code}`)))
      })
      this.child.removeAllListeners('exit')
    }
    const child = this.child
    return new Promise((settle) => {
      this.last = { count: -1, since: Date.now() }
      let limit: string | null = null
      const watch = setInterval(() => {
        limit ??= this.exceeded(child)
        if (limit !== null) child.kill('SIGKILL')
      }, 500)
      const end = (result: { done: Done } | { limit: string; doing: Doing }): void => {
        clearInterval(watch)
        child.removeAllListeners('message')
        child.removeAllListeners('exit')
        settle(result)
      }
      child.once('message', (done: Done) => end({ done }))
      child.once('exit', () => {
        this.child = null
        end({ limit: limit ?? memoryExceeded, doing: this.doing()! })
      })
      child.send({ positions: task.positions, forms: this.forms } satisfies Told)
    })
  }

  // A worker keeps every module it ran, so it is replaced now and then.
  stop(): void {
    this.child?.kill('SIGKILL')
    this.child = null
  }
}

const batchPath = (directory: string, batch: number): string =>
  join(directory, `batch-${String(batch).padStart(5, '0')}.json`)

const overBudget = (space: Space, at: number, why: string): Tally => ({
  ...emptyTally(),
  counts: { [`${kindOfCombination(space.combinations.at(at)!)}||over budget`]: 1 },
  reasons: { [`over budget|${why}, at ${space.combinations.at(at)!.outer.id}`]: 1 },
})

async function runBatches(
  space: Space,
  batches: readonly (readonly number[])[],
  wanted: readonly number[],
  directory: string,
  workers: number,
  forms: readonly string[] | undefined,
): Promise<void> {
  const standing = (at: number): string => {
    const { outer, slot } = space.combinations.at(at)!
    return `${slot} ${outer.id}`
  }
  const left = wanted.filter((batch) => !existsSync(batchPath(directory, batch)))
  const started = Date.now()
  let ended = 0
  await Promise.all(
    [...Array(workers).keys()].map(async (index) => {
      const worker = new Worker(directory, String(index), forms)
      // How many lists the worker's process has been given.
      let ran = 0
      for (;;) {
        const batch = left.shift()
        if (batch === undefined) break
        if (ran > 12) {
          worker.stop()
          ran = 0
        }
        // How many combinations with a step over the operand did not end. Past a few none of them
        // is asked, as each one costs a worker its start: the batch begins again without them all,
        // so that it does not turn on which of them were met first.
        const unended = new Map<string, number>()
        const givenUp = new Set<string>()
        const asked = (): Task[] => {
          const positions = batches[batch]!.filter((at) => !givenUp.has(standing(at)))
          return positions.length > 0 ? [{ batch, positions }] : []
        }
        let tallies: Tally[] = []
        let tasks = asked()
        for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
          ran++
          const result = await worker.run(task)
          if ('done' in result) {
            if ('tally' in result.done) {
              tallies.push(result.done.tally)
              continue
            }
            // What failed may have taken the server with it, so that the rest starts anew.
            worker.stop()
            ran = 0
            const { failure } = result.done
            console.error(`batch ${batch}, ${task.positions.length} combinations: ${failure}`)
            if (failure.includes(unclassified)) throw new Error(failure)
            const [only] = task.positions
            if (task.positions.length === 1)
              tallies.push(overBudget(space, only!, `it failed with ${failure.split('\n')[0]}`))
            else tasks.unshift(...without(task, { from: 0, to: task.positions.length }))
            continue
          }
          const { doing, limit } = result
          // Past its memory by what earlier batches left, where it ran any.
          if (ran > 1 && limit === memoryExceeded) {
            ran = 0
            tasks.unshift(task)
            continue
          }
          ran = 0
          console.error(`batch ${batch}: ${limit} in ${doing.phase} at ${doing.from}..${doing.to}`)
          if (doing.to - doing.from === 1) {
            const at = task.positions[doing.from]!
            // Which of its limits it is past first is the machine's to say.
            tallies.push(overBudget(space, at, `${doing.phase} past its time or memory`))
            const count = (unended.get(standing(at)) ?? 0) + 1
            unended.set(standing(at), count)
            if (count === unendedAtMost) {
              givenUp.add(standing(at))
              unended.clear()
              tallies = []
              tasks = asked()
              continue
            }
          }
          tasks.unshift(...without(task, doing))
        }
        for (const at of batches[batch]!)
          if (givenUp.has(standing(at)))
            tallies.push(overBudget(space, at, 'some with the step did not end and none is asked'))
        save(batchPath(directory, batch), merge(tallies))
        ended++
        const each = (Date.now() - started) / ended / 60_000
        console.error(
          `${wanted.length - left.length} of ${wanted.length} batches taken; ${(each * left.length).toFixed(0)} min left`,
        )
      }
      worker.stop()
    }),
  )
}

// Each step once, over columns and over constants.
export const expressionsOf = (space: Space): string[] =>
  [...new Map(space.instances.map((instance) => [instance.step, instance])).values()].flatMap(
    ({ types, sql }) =>
      operandForms
        .filter((form) => form.holder === undefined && form.body === undefined)
        .map((form) =>
          sql(
            types.map((type, at) => {
              const column = {
                name: `x${at}`,
                spelled: space.catalog.types.get(type)!.spelled,
                texts: [],
              }
              return form.operand(column, 0, column.name)
            }),
          ),
        ),
  )

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      workers: { type: 'string', default: '3' },
      out: { type: 'string', default: 'artifacts/check-combinations' },
      postgres: { type: 'string', default: '../postgres-REL_18_6' },
      // The batches to run, from one to before another; all of them where none are told.
      from: { type: 'string', default: '0' },
      to: { type: 'string' },
      // Only the combinations whose SQL over the types has the text.
      only: { type: 'string' },
      // Only the steps by themselves.
      single: { type: 'boolean', default: false },
      // Only the operand forms named, by commas.
      forms: { type: 'string' },
      // Where the findings are written as fixtures, their causes to be told by hand.
      fixtures: { type: 'string' },
      // How many steps deep the combinations are: 2 for every step and pair, 3 for the
      // combinations of kinds.
      levels: { type: 'string', default: '2' },
      // Of three steps, every how many batches one is asked, so that a run of a given length is
      // spread over all of them; a batch is of steps over the same inner one, which makes it cheap
      // to compile.
      every: { type: 'string', default: '1' },
    },
  })
  if (values.levels !== '2' && values.levels !== '3')
    throw new Error(`Combinations are 2 or 3 steps deep, not ${values.levels}`)
  const three = values.levels === '3'
  const kept = resolve(repository, values.out, treeFingerprint())
  mkdirSync(kept, { recursive: true })
  const factsPath = join(kept, 'facts.json'),
    nodesPath = join(kept, 'nodes.json')
  if (!existsSync(nodesPath)) {
    const pg = await prepareServer()
    if (!existsSync(factsPath)) save(factsPath, await readServerFacts(pg))
    const nodes = await nodeCoverage(
      pg,
      regressionExpressionNodes(resolve(repository, values.postgres)),
      expressionsOf(buildSpace(load<ServerFacts>(factsPath))),
    )
    await pg.close()
    if (nodes.missing.length > 0)
      throw new Error(`No step is made of these expression nodes: ${nodes.missing.join(', ')}`)
    save(nodesPath, nodes)
  }
  const triplesPath = join(kept, 'facts-three.json')
  if (three && !existsSync(triplesPath)) save(triplesPath, await withTriples(load(factsPath)))
  const facts = load<ServerFacts>(three ? triplesPath : factsPath)
  const space = buildSpace(facts)
  const every = Number(values.every)
  if (!three && every !== 1) throw new Error('Only combinations of three steps are asked in part')
  const whole = batchesOf(space, batchSize, leavesAtMost).filter((_, at) => at % every === 0)
  const forms = values.forms?.split(',')
  const unknown = forms?.filter((name) => !operandForms.some((form) => form.name === name)) ?? []
  if (unknown.length > 0) throw new Error(`No operand form is named ${unknown.join(', ')}`)
  const single = (batch: readonly number[]): number[] =>
    batch.filter((at) => !values.single || space.combinations.at(at)!.inner === null)
  const selected = (values.only === undefined ? whole : having(space, whole, values.only)).flatMap(
    (batch) => (single(batch).length > 0 ? [single(batch)] : []),
  )
  const window: [number, number | undefined] = [
    Number(values.from),
    values.to === undefined ? undefined : Number(values.to),
  ]
  // Of three steps, the batches from one to before another are what the run asks, and its
  // report says so.
  const batches = three ? selected.slice(...window) : selected
  const everything = values.only === undefined && !values.single && forms === undefined
  const directory =
    everything && !three
      ? kept
      : join(
          kept,
          createHash('sha256')
            .update(
              JSON.stringify([
                values.only ?? null,
                values.single,
                forms ?? null,
                ...(three ? [3, every] : []),
              ]),
            )
            .digest('hex')
            .slice(0, 8),
        )
  mkdirSync(directory, { recursive: true })
  if (directory !== kept) save(join(directory, 'facts.json'), facts)
  // A batch is kept under its place among all those selected, so that a run of some of them
  // finds only its own.
  const first = three ? Number(values.from) : 0
  const numbered = [...batches.keys()].map((at) => first + at)
  const wanted = three ? numbered : numbered.slice(...window)
  await runBatches(space, selected, wanted, directory, Number(values.workers), forms)

  const ended = numbered.filter((batch) => existsSync(batchPath(directory, batch)))
  const tally = merge(ended.map((batch) => load<Tally>(batchPath(directory, batch))))
  const shrunkPath = join(
    directory,
    first === 0 ? `shrunk-${ended.length}.json` : `shrunk-${first}-${ended.length}.json`,
  )
  if (!existsSync(shrunkPath)) {
    const session = { pg: await prepareServer(), context: facts.context, values: new Map() }
    const cases = wrongCases(space, tally.wrong)
    save(
      shrunkPath,
      await shrink(cases, asking(session, space), (count) =>
        console.error(`${count} of ${cases.length} wrong cases shrunk`),
      ),
    )
    await session.pg.close()
  }
  const findings = groupFindings(load<Shrunk[]>(shrunkPath))
  const report = renderReport(
    space,
    load<NodeCoverage>(nodesPath),
    tally,
    findings,
    { run: ended.length, all: batches.length },
    {
      every,
      asked: batches.reduce((sum, batch) => sum + batch.length, 0),
      window: { from: Number(values.from), batches: batches.length, of: selected.length },
      forms: forms ?? operandForms.map((form) => form.name),
    },
  )
  const own = fileURLToPath(new URL('./report.txt', import.meta.url))
  // A run of three steps tells what of them it asks.
  const reportPath =
    (everything || (three && values.only === undefined && !values.single)) &&
    ended.length === batches.length
      ? own
      : join(directory, 'report.txt')
  writeFileSync(
    reportPath,
    reportPath === own ? withSection(readFileSync(own, 'utf8'), report) : report,
  )
  console.log(reportPath)
  if (values.fixtures !== undefined) writeFileSync(values.fixtures, renderFixtures(findings))
}

// The facts with the combinations of three steps by kind, the server asked for the types of the
// steps over the types others give that it was not asked for before.
async function withTriples(facts: ServerFacts): Promise<ServerFacts> {
  const pg = await prepareServer()
  const results = { ...facts.results }
  for (;;) {
    const table = tripleTable({ ...facts, results })
    if (!('missing' in table)) {
      await pg.close()
      return { ...facts, results, triples: table }
    }
    const { catalog, samples } = spaceBase(facts)
    console.error(`asking the types of ${table.missing.length} steps over others`)
    const answers = await described(pg, catalog, samples, table.missing)
    const keys = new Map([...catalog.types.values()].map((type) => [type.oid, type.key]))
    table.missing.forEach(({ id }, at) => {
      const answer = answers[at]!
      results[id] = typeof answer === 'number' ? (keys.get(answer) ?? 'none') : answer
    })
  }
}

// The combinations whose SQL over their types has the text, cut into batches anew.
function having(space: Space, batches: readonly (readonly number[])[], text: string): number[][] {
  const chosen = batches.flat().filter((at) => {
    const { inner, outer } = space.combinations.at(at)!
    return `${outer.id} ${inner?.id ?? ''}`.includes(text)
  })
  const cut: number[][] = []
  for (let from = 0; from < chosen.length; from += 250) cut.push(chosen.slice(from, from + 250))
  return cut
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()

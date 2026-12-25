import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'tsup'

// What importing each module of the built TypeScript runtime package costs: the modules Node loads
// for it unbundled and how long that takes, and its size bundled. Run after the package is built
// (`pnpm --dir packages/runtime build`); the times are of the machine that runs it.
const built = fileURLToPath(new URL('../../packages/runtime/dist/', import.meta.url))

const entries: readonly (readonly [string, string])[] = [
  ["the package root (the settings' types and the version)", 'index.js'],
  ["the settings' constructors", 'settings.js'],
  ['collations', 'pg/collation.js'],
  ['query support', 'queryable.js'],
  ['codecs', 'codecs.js'],
  ['arrays', 'pg/array.js'],
  ['array codec', 'array-codec.js'],
  ['ranges over integers', 'pg/integer-ranges.js'],
  ['ranges over numeric', 'pg/numeric-ranges.js'],
  ['ranges over date', 'pg/date-ranges.js'],
  ['ranges over timestamp', 'pg/timestamp-ranges.js'],
  ['ranges over timestamptz', 'pg/timestamptz-ranges.js'],
  ['range codec', 'range-codec.js'],
  ['composites', 'pg/composite.js'],
  ['composite codec', 'composite-codec.js'],
  ['the element types', 'pg/element-types.js'],
  ['parameter readers', 'parameter-parts.js'],
  ['CHECK refinements', 'check-refinements.js'],
  ['numeric', 'pg/numeric.js'],
  ['numeric codec', 'numeric-codec.js'],
  ['uuid', 'pg/uuid.js'],
  ['uuid codec', 'uuid-codec.js'],
  ['date', 'pg/date.js'],
  ['date codec', 'date-codec.js'],
  ['time', 'pg/time.js'],
  ['time codec', 'time-codec.js'],
  ['timetz', 'pg/timetz.js'],
  ['timetz codec', 'timetz-codec.js'],
  ['timestamp', 'pg/timestamp.js'],
  ['timestamp codec', 'timestamp-codec.js'],
  ['timestamptz', 'pg/timestamptz.js'],
  ['timestamptz codec', 'timestamptz-codec.js'],
  ['interval', 'pg/interval.js'],
  ['interval codec', 'interval-codec.js'],
  ['inet and cidr', 'pg/network.js'],
  ['inet and cidr codecs', 'network-codec.js'],
  ['macaddr and macaddr8', 'pg/macaddr.js'],
  ['macaddr and macaddr8 codecs', 'macaddr-codec.js'],
  ['bit and varbit', 'pg/bits.js'],
  ['bit and varbit codecs', 'bits-codec.js'],
  ['the geometric types', 'pg/geometry.js'],
  ['the geometric codecs', 'geometry-codec.js'],
  ['money', 'pg/money.js'],
  ['money codec', 'money-codec.js'],
  ['tsvector and tsquery', 'pg/text-search.js'],
  ['tsvector and tsquery codecs', 'text-search-codec.js'],
  ['xml', 'pg/xml.js'],
  ['xml codec', 'xml-codec.js'],
  ['json and jsonb', 'pg/json.js'],
  ['json and jsonb codecs', 'json-codec.js'],
  ["the server's small types", 'pg/system.js'],
  ['log position and row place codecs', 'position-codec.js'],
  ['"char" codec', 'char-codec.js'],
  ['snapshot codecs', 'snapshot-codec.js'],
  ['int2vector and oidvector codecs', 'vector-codec.js'],
  ['refcursor codec', 'refcursor-codec.js'],
  ['jsonpath', 'pg/jsonpath.js'],
  ['jsonpath codec', 'jsonpath-codec.js'],
  ['the OID aliases', 'pg/oid-aliases.js'],
  ['the OID alias codecs', 'oid-alias-codec.js'],
  ['aclitem', 'pg/aclitem.js'],
  ['aclitem codec', 'aclitem-codec.js'],
  ['expression conversions', 'expression.js'],
  ['every helper', 'runtime.js'],
  ['the evaluator values alone', 'evaluator/checkruntime/values.js'],
  ['the evaluator functions of one source file (uuid)', 'evaluator/pg_catalog/uuid.js'],
  ['time zone tables', 'evaluator/pg_catalog/timezone_tables.js'],
  ['Unicode tables', 'evaluator/checkruntime/unicode_tables.js'],
  ['regular expression engine', 'evaluator/regexengine/regex.js'],
  ['every evaluator value (checkruntime)', 'evaluator/checkruntime/runtime.js'],
  ['the whole evaluator', 'evaluator/pg_catalog/operations.js'],
]

const recorder = `import { register } from 'node:module'
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads'
const { port1, port2 } = new MessageChannel()
const hooks = 'let port\\n' +
  'export function initialize(data) { port = data.port }\\n' +
  'export async function load(url, context, next) { port.postMessage(url); return next(url, context) }\\n'
register('data:text/javascript,' + encodeURIComponent(hooks), { data: { port: port2 }, transferList: [port2] })
await import(process.argv[2])
const loaded = []
for (let message; (message = receiveMessageOnPort(port1)); ) loaded.push(message.message)
console.log(JSON.stringify(loaded))
`

const runs = 15
const loadOnce = (entry: string): number =>
  Number(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const start = performance.now(); await import(${JSON.stringify(entry)}); console.log(performance.now() - start)`,
      ],
      { encoding: 'utf8' },
    ),
  )
const median = (times: number[]): number =>
  times.sort((left, right) => left - right)[Math.floor(times.length / 2)]!

async function bundledSize(entry: string, directory: string): Promise<[number, number]> {
  const outDir = join(directory, 'bundle')
  await build({
    entry: { bundle: entry },
    outDir,
    format: ['esm'],
    platform: 'node',
    target: 'es2022',
    bundle: true,
    splitting: false,
    minify: true,
    treeshake: true,
    dts: false,
    sourcemap: false,
    clean: true,
    silent: true,
    config: false,
  })
  const content = readFileSync(join(outDir, 'bundle.js'))
  return [content.length, gzipSync(content).length]
}

const kilobytes = (bytes: number): string => (bytes / 1000).toFixed(1)

const directory = mkdtempSync(join(tmpdir(), 'pgsid-runtime-loads-'))
try {
  const recorderPath = join(directory, 'recorder.mjs')
  writeFileSync(recorderPath, recorder)
  const rows: string[] = []
  // Each module timed in turn, so that what else the machine is doing falls on each alike.
  const times = entries.map((): number[] => [])
  for (let run = 0; run < runs; run++)
    entries.forEach(([, path], index) =>
      times[index]!.push(loadOnce(pathToFileURL(join(built, path)).href)),
    )
  for (const [index, [name, path]] of entries.entries()) {
    const loaded = (
      JSON.parse(
        execFileSync(process.execPath, [recorderPath, pathToFileURL(join(built, path)).href], {
          encoding: 'utf8',
        }),
      ) as string[]
    )
      .filter((url) => url.startsWith('file:'))
      .map((url) => fileURLToPath(url))
    const bytes = loaded.reduce((total, file) => total + statSync(file).size, 0)
    const evaluator = loaded.filter((file) => relative(built, file).startsWith('evaluator/')).length
    const [minified, gzipped] = await bundledSize(join(built, path), directory)
    rows.push(
      `| ${name} | \`${path}\` | ${loaded.length} | ${evaluator} | ${kilobytes(bytes)} | ${median(times[index]!).toFixed(1)} | ${kilobytes(minified)} | ${kilobytes(gzipped)} |`,
    )
  }
  console.log(
    [
      `Median of ${runs} loads each, in a process of its own; sizes in kB (1 kB = 1,000 bytes).`,
      '',
      '| Import | Module | Modules loaded | Of the evaluator | Loaded, kB | Load, ms | Bundled and minified, kB | and gzipped, kB |',
      '|---|---|---:|---:|---:|---:|---:|---:|',
      ...rows,
    ].join('\n'),
  )
} finally {
  rmSync(directory, { recursive: true, force: true })
}

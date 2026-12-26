import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

// Packs the measured character classes and case mappings of each glibc release into the evaluator's
// tables, and writes the releases' names where the settings and the connection query hold them. A
// number is written in base 32, its last digit from ']' on and those before it from '(' on.
const root = new URL('../../', import.meta.url)
const measured = new URL('vendor/glibc-ctype/', root)
const lastPoint = 0x10ffff

function number(value) {
  let text = String.fromCharCode(93 + (value % 32))
  for (value = Math.floor(value / 32); value; value = Math.floor(value / 32))
    text = String.fromCharCode(40 + (value % 32)) + text
  return text
}
const signed = (value) => number(value < 0 ? -2 * value - 1 : 2 * value)

// The classes a server gives a character, one bit each in the order of a character profile's:
// PostgreSQL decides ascii, blank, cntrl and xdigit itself, and a word character is an alphanumeric
// one or an underscore.
function profileClasses(point, classes) {
  const has = (bit) => (classes >> bit) & 1
  const character = String.fromCodePoint(point)
  const bits = [
    has(0),
    has(1),
    has(2),
    has(3),
    has(4),
    point < 0x80,
    point === 9 || point === 32,
    point < 0x20 || (point >= 0x7f && point <= 0x9f),
    has(5),
    has(6),
    has(7),
    has(8),
    /^[0-9A-Fa-f]$/u.test(character),
    has(4) || character === '_',
  ]
  return bits.reduce((sum, bit, index) => sum + (bit ? 2 ** index : 0), 0)
}
// The classes that decide how a pattern is read: digit, alpha, space and alnum.
const readingClasses = 1 + 2 + 8 + 16
const alphanumeric = 16

// A release: its name, and each of its tables with the locales that have it, the common one first.
function read(file) {
  const release = { tables: [] }
  let section
  for (const line of readFileSync(new URL(file, measured), 'utf8').trimEnd().split('\n')) {
    const [key, ...values] = line.split(' ')
    if (key === 'locales') {
      const base = release.tables[0]
      release.tables.push({
        locales: values.map((name) => name.replace('.UTF-8', '')),
        classes: base ? base.classes.slice() : new Uint16Array(lastPoint + 1),
        cases: new Map(base?.cases),
      })
    } else if (key === 'classes' || key === 'cases') section = key
    else if (release.tables.length === 0) release[key] = values
    else {
      const table = release.tables.at(-1)
      const [first, second, third] = [key, ...values].map((part) => parseInt(part, 16))
      if (section === 'cases') {
        if (second === first && third === first) table.cases.delete(first)
        else table.cases.set(first, [second, third])
      } else
        for (let point = first; point <= second; point++)
          table.classes[point] = profileClasses(point, third)
    }
  }
  for (const { cases, locales } of release.tables)
    for (const locale of locales) if (/[ .]/.test(locale)) throw new Error(`No name: ${locale}`)
  return { name: release.library[0], unnamed: release.unnamed, tables: release.tables }
}
const mapped = (table, point) => table.cases.get(point) ?? [point, point]

const masks = []
const mask = (value) => {
  if (!masks.includes(value)) masks.push(value)
  return number(masks.indexOf(value))
}
function runs(classes) {
  const found = []
  for (let point = 0, first = 0; point <= lastPoint; point++)
    if (point === lastPoint || classes[point + 1] !== classes[point]) {
      found.push({ first, last: point, classes: classes[point] })
      first = point + 1
    }
  return found
}
// Runs of characters in the same classes: the place of the classes in the list, and one less than
// how many characters.
const packClasses = (classes) =>
  runs(classes)
    .map((run) => mask(run.classes) + number(run.last - run.first))
    .join('')
// The runs in which one table differs from another, each after its distance from the end of the one
// before.
function packClassChanges(classes, base) {
  let text = ''
  let end = 0
  for (const run of runs(classes)) {
    let { first, last } = run
    while (first <= last && classes[first] === base[first]) first++
    if (first > last) continue
    while (classes[last] === base[last]) last--
    text += number(first - end) + mask(run.classes) + number(last - first)
    end = last + 1
  }
  return text
}

// Runs of characters with another case, each after its distance from the end of the one before:
// an even number is twice one less than how many pairs of an upper and a lower case follow each
// other, and an odd one is one more than twice one less than how many characters have their lower
// and their upper case at the two distances that follow it.
function packCases(cases) {
  const points = [...cases.keys()].sort((a, b) => a - b)
  const pair = (index) => {
    const point = points[index]
    if (points[index + 1] !== point + 1) return false
    const [lower, upper] = cases.get(point)
    const [nextLower, nextUpper] = cases.get(point + 1)
    return lower === point + 1 && upper === point && nextLower === point + 1 && nextUpper === point
  }
  let text = ''
  let end = 0
  for (let index = 0; index < points.length;) {
    const point = points[index]
    const distances = (at) => cases.get(points[at]).map((target) => target - points[at])
    const [lower, upper] = distances(index)
    let run = 1
    while (
      points[index + run] === point + run &&
      distances(index + run)[0] === lower &&
      distances(index + run)[1] === upper
    )
      run++
    let pairs = 0
    while (points[index + 2 * pairs] === point + 2 * pairs && pair(index + 2 * pairs)) pairs++
    text += number(point - end)
    if (2 * pairs > run) {
      text += number(2 * (pairs - 1))
      run = 2 * pairs
    } else text += number(2 * (run - 1) + 1) + signed(lower) + signed(upper)
    index += run
    end = point + run
  }
  return text
}
function packCaseChanges(table, base) {
  const changes = new Map()
  for (const point of new Set([...table.cases.keys(), ...base.cases.keys()]))
    if (String(mapped(table, point)) !== String(mapped(base, point)))
      changes.set(point, mapped(table, point))
  return packCases(changes)
}

const version = (name) => Number(name.split('-')[0].split('.')[1])
const releases = readdirSync(measured)
  .filter((name) => name.endsWith('.txt'))
  .map(read)
  .sort((a, b) => version(a.name) - version(b.name) || (a.name < b.name ? -1 : 1))
const newest = releases.at(-1).tables[0]

// The C rules of ASCII, which the common tables keep, and which the reading of a pattern keeps in
// every table: the evaluator reads one by them.
for (const { name, tables } of releases)
  for (const table of tables)
    for (let point = 0; point < 128; point++) {
      const character = String.fromCharCode(point)
      const reading =
        (/\d/.test(character) ? 1 + alphanumeric : 0) +
        (/[a-z]/i.test(character) ? 2 + alphanumeric : 0) +
        ((point >= 9 && point <= 13) || point === 32 ? 8 : 0)
      const common =
        table !== tables[0] ||
        (mapped(table, point)[0] === character.toLowerCase().charCodeAt(0) &&
          mapped(table, point)[1] === character.toUpperCase().charCodeAt(0))
      if ((table.classes[point] & readingClasses) !== reading || !common)
        throw new Error(`${name} treats ${point} of ${table.locales[0]} otherwise than C does`)
    }

const place = (tables, table) => {
  if (!tables.includes(table)) tables.push(table)
  return tables.indexOf(table)
}
const classTables = []
const caseTables = []
// Each difference from a common table once: the classes, the cases, and the characters it leaves
// open. The first is none.
const differences = [['', '', '']]
const difference = (...parts) => {
  const found = differences.findIndex((other) => String(other) === String(parts))
  return found >= 0 ? found : differences.push(parts) - 1
}

// What every release makes of ASCII, and of what that is mapped to, is what one that is not held
// is taken to make of it: the newest one's, but for the characters two releases differ in.
function shared(locale) {
  const tables = releases.flatMap((release) =>
    release.tables.filter((table) => table.locales.includes(locale)),
  )
  const last = tables.at(-1)
  const same = (read) => tables.every((table) => read(table) === read(last))
  const classes = newest.classes.slice()
  const cases = new Map(newest.cases)
  let open = ''
  for (let point = 1; point < 128; point++) {
    const images = mapped(last, point)
    if (
      !same((table) => String(mapped(table, point))) ||
      !images.every((image) => same((table) => table.classes[image] & alphanumeric))
    )
      // A character in another case is one that others are matched by.
      return ['', '', String.fromCharCode(...Array.from({ length: 127 }, (_, index) => index + 1))]
    if (!same((table) => table.classes[point])) {
      open += String.fromCharCode(point)
      continue
    }
    for (const character of [point, ...images]) {
      classes[character] = last.classes[character]
      cases.set(character, mapped(last, character))
    }
  }
  return [packClassChanges(classes, newest.classes), packCaseChanges({ cases }, newest), open]
}

const libraries = [
  { name: 'glibc', table: newest },
  ...releases.map(({ name, tables }) => ({ name: `glibc ${name}`, table: tables[0] })),
].map(({ name, table }) => ({
  name,
  classes: place(classTables, packClasses(table.classes)),
  cases: place(caseTables, packCases(table.cases)),
}))

// The locales by the differences they have in each library: one more than its place, or 0 where the
// release has no such locale.
const names = [
  ...new Set(releases.flatMap(({ tables }) => tables.flatMap(({ locales }) => locales))),
].sort()
const groups = new Map()
const packed = new Map()
const changes = (table, base) => {
  if (!packed.has(table))
    packed.set(
      table,
      difference(packClassChanges(table.classes, base.classes), packCaseChanges(table, base), ''),
    )
  return packed.get(table)
}
for (const locale of names) {
  const row = [difference(...shared(locale)) + 1]
  for (const { tables } of releases) {
    const table = tables.find(({ locales }) => locales.includes(locale))
    row.push(table ? changes(table, tables[0]) + 1 : 0)
  }
  const key = row.map(number).join('')
  groups.set(key, [...(groups.get(key) ?? []), locale])
}
// The locales whose name stands for UTF-8 without saying so, in every release that has them.
const unnamed = names.filter((locale) =>
  releases.every(
    (release) =>
      release.unnamed.includes(locale) ||
      !release.tables.some(({ locales }) => locales.includes(locale)),
  ),
)

const constant = (name, type, values) =>
  `const ${name}: &[${type}] = &[\n${values.map((value) => `    ${rustText(value)},\n`).join('')}];\n`
const rustText = (value) =>
  typeof value === 'number'
    ? String(value)
    : `"${value.replace(/["\\\x00-\x1f\x7f]/g, (character) =>
        character === '"' || character === '\\'
          ? `\\${character}`
          : `\\x${character.charCodeAt(0).toString(16).padStart(2, '0')}`,
      )}"`
const listed = (values) => ` ${values.join(' ')} `
const evaluatorTables = `// Generated by tools/check-glibc-ctype/generate.mjs.
${constant(
  'CTYPE_LIBRARIES',
  '&str',
  libraries.map((library) => library.name),
)}${constant(
  'CTYPE_LIBRARY_CLASSES',
  'usize',
  libraries.map((library) => library.classes),
)}${constant(
  'CTYPE_LIBRARY_CASES',
  'usize',
  libraries.map((library) => library.cases),
)}${constant('CTYPE_LOCALES', '&str', [...groups.values()].map(listed))}${constant(
  'CTYPE_LOCALE_TABLES',
  '&str',
  [...groups.keys()],
)}${constant('CTYPE_UNNAMED_LOCALES', '&str', [listed(unnamed)])}${constant(
  'CTYPE_CHANGED_CLASSES',
  '&str',
  differences.map(([classes]) => classes),
)}${constant(
  'CTYPE_CHANGED_CASES',
  '&str',
  differences.map(([, cases]) => cases),
)}${constant(
  'CTYPE_OPEN_CHARACTERS',
  '&str',
  differences.map(([, , open]) => open),
)}${constant('CTYPE_CLASS_MASKS', 'usize', masks)}${constant(
  'CTYPE_CLASS_TABLES',
  '&str',
  classTables,
)}${constant('CTYPE_CASE_TABLES', '&str', caseTables)}`

// Characters that tell the common tables from each other by whether they are alphanumeric: few of
// them, none with a case, and for each release what initcap makes of an x after each of them.
function telling() {
  const tables = classTables.map((_, index) => {
    const at = libraries.findIndex((library) => library.classes === index)
    return at === 0 ? newest : releases[at - 1].tables[0]
  })
  const is = (table, point) => (table.classes[point] & alphanumeric ? 'x' : 'X')
  const candidates = []
  const seen = new Set()
  for (let point = 128; point <= lastPoint; point++) {
    const row = tables.map((table) => is(table, point)).join('')
    if (seen.has(row) || !/xX|Xx/.test(row)) continue
    if (releases.some(({ tables: [table] }) => table.cases.has(point))) continue
    seen.add(row)
    candidates.push({ point, row })
  }
  const chosen = []
  const kinds = () => new Set(tables.map((_, at) => chosen.map(({ row }) => row[at]).join(''))).size
  for (;;) {
    const before = kinds()
    let best
    for (const candidate of candidates) {
      chosen.push(candidate)
      const count = kinds()
      chosen.pop()
      if (count > (best?.count ?? before)) best = { candidate, count }
    }
    if (!best) break
    chosen.push(best.candidate)
  }
  const points = chosen.map(({ point }) => point).sort((a, b) => a - b)
  const answers = releases.map(({ name, tables: [table] }) => ({
    name,
    answer: points.map((point) => is(table, point)).join(''),
  }))
  for (const { name, answer } of answers)
    for (const other of answers)
      if (other.name !== name && other.answer === answer && version(other.name) === version(name))
        throw new Error(`No character tells ${name} from ${other.name}`)
  return { points, answers }
}
const { points, answers } = telling()
const query = new URL('crates/pgsid/src/connection.sql', root)
const told = (text, tag, value) => {
  const pattern = new RegExp(`'[^']*'(?= /\\* ${tag} \\*/)`)
  if (!pattern.test(text)) throw new Error(`connection.sql has no ${tag}`)
  return text.replace(pattern, `'${value}'`)
}
const connectionQuery = told(
  told(readFileSync(query, 'utf8'), 'characters', points.join(' ')),
  'releases',
  answers.map(({ name, answer }) => `${name}=${answer}`).join(' '),
)

const heading = 'Generated by tools/check-glibc-ctype/generate.mjs. The libraries whose classes and'
const lines = (indent) => libraries.map(({ name }) => `${indent}"${name}",\n`).join('')
const outputs = [
  ['crates/check-evaluator/src/operations/pg_catalog/ctype_tables.generated.rs', evaluatorTables],
  ['crates/pgsid/src/connection.sql', connectionQuery],
  [
    'packages/runtime/src/character-libraries.ts',
    `// ${heading}\n// mappings the evaluator holds, and one whose version is not known.\nexport const characterLibraries = [\n${lines('  ').replaceAll('"', "'")}] as const\n`,
  ],
  [
    'go/character_libraries.go',
    `// Code generated by tools/check-glibc-ctype/generate.mjs. DO NOT EDIT.\n\npackage pgsid\n\n// The libraries whose classes and mappings the evaluator holds, and one whose version is not known.\nfunc characterLibraries() []string {\n\treturn []string{\n${lines('\t\t')}\t}\n}\n`,
  ],
  [
    'crates/pgsid/src/character_libraries.rs',
    `// ${heading}\n// mappings the evaluator holds, and one whose version is not known.\npub(crate) const CHARACTER_LIBRARIES: &[&str] = &[\n${lines('    ')}];\n`,
  ],
]
for (const [path, content] of outputs) {
  const url = new URL(path, root)
  if (!process.argv.includes('--check')) writeFileSync(url, content)
  else if (readFileSync(url, 'utf8') !== content)
    throw new Error(`${path} is stale; run tools/check-glibc-ctype/generate.mjs`)
}

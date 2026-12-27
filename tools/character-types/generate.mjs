import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

// Packs the measured character classes and case mappings of each library into the evaluator's tables,
// and writes the libraries' names where the settings and the connection query hold them. A library is
// a version of a source: glibc, musl, or PostgreSQL itself. A number is written in base 32, its last
// digit from ']' on and those before it from '(' on.
const root = new URL('../../', import.meta.url)
const measured = new URL('vendor/character-types/', root)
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

// A library: its name, its source, and each of its tables with the locales that have it, the common
// one first. A server has no locale of musl to name, and takes any name.
function read(file) {
  const facts = {}
  const tables = []
  let section
  for (const line of readFileSync(new URL(file, measured), 'utf8').trimEnd().split('\n')) {
    const [key, ...values] = line.split(' ')
    if (key === 'locales') {
      const base = tables[0]
      tables.push({
        locales: values.map((name) => name.replace('.UTF-8', '')),
        classes: base ? base.classes.slice() : new Uint16Array(lastPoint + 1),
        cases: new Map(base?.cases),
        strings: new Map(),
        ignorable: [],
        cased: [],
      })
    } else if (['classes', 'cases', 'strings', 'final', 'ignorable', 'cased'].includes(key))
      section = key
    else if (tables.length === 0) facts[key] = values
    else {
      const table = tables.at(-1)
      const points = [key, ...values].map((part) => parseInt(part, 16))
      const [first, second, third] = points
      if (key === 'begun') table.begun = values[0] === '1'
      else if (section === 'strings')
        table.strings.set(
          first,
          [0, 2, 1, 3].map((at) => values[at].split(',').map((part) => parseInt(part, 16))),
        )
      else if (section === 'final') {
        if (first !== 0x3a3 || third !== 0x3c2)
          throw new Error(`${file} maps ${key} by where it stands`)
      } else if (section === 'ignorable' || section === 'cased') table[section].push(points)
      else if (section === 'cases') {
        if (second === first && third === first) table.cases.delete(first)
        else table.cases.set(first, [second, third])
      } else
        for (let point = first; point <= second; point++)
          table.classes[point] = profileClasses(point, third)
    }
  }
  for (const { locales } of tables)
    for (const locale of locales) if (/[ .]/.test(locale)) throw new Error(`No name: ${locale}`)
  const [source, release] = facts.library
  return {
    name: `${source} ${release}`,
    source,
    release,
    unnamed: facts.unnamed ?? [],
    codepoint: facts.codepoint ?? [],
    tables,
  }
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
// The runs in which one table differs from another, each after its distance from the end of the one
// before: the place of the classes in the list, and one less than how many characters.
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

const parts = (release) => release.split('-')[0].split('.').map(Number)
const later = (a, b) => {
  const [first, second] = [parts(a.release), parts(b.release)]
  return first[0] - second[0] || first[1] - second[1] || (a.release < b.release ? -1 : 1)
}
const held = readdirSync(measured)
  .filter((name) => name.endsWith('.txt'))
  .map(read)
const sources = ['glibc', 'musl', 'postgresql'].map((name) => ({
  name,
  releases: held.filter(({ source }) => source === name).sort(later),
}))
const releases = sources.flatMap((source) => source.releases)
// The C rules of ASCII, which the common tables keep, and which the reading of a pattern keeps in
// every table: the evaluator reads one by them. The i alone may be mapped as in Turkish.
for (const { name, tables } of releases)
  for (const table of tables)
    for (let point = 0; point < 128; point++) {
      const character = String.fromCharCode(point)
      const reading =
        (/\d/.test(character) ? 1 + alphanumeric : 0) +
        (/[a-z]/i.test(character) ? 2 + alphanumeric : 0) +
        ((point >= 9 && point <= 13) || point === 32 ? 8 : 0)
      const c = [character.toLowerCase(), character.toUpperCase()].map((to) => to.charCodeAt(0))
      // The i of Turkish, whose upper case has a dot and whose dotless form is the lower case of I.
      const dotted = { i: [0x69, 0x130], I: [0x131, 0x49] }[character] ?? c
      const common =
        String(mapped(table, point)) === String(c) ||
        (table !== tables[0] && String(mapped(table, point)) === String(dotted))
      if ((table.classes[point] & readingClasses) !== reading || !common)
        throw new Error(`${name} treats ${point} of ${table.locales[0]} otherwise than C does`)
    }

// How a table treats the letters of the English names of months and days, which are found in a text
// once both are mapped to upper and then to lower case: by the characters that become other letters
// of a name than C makes of them.
const calendarNames =
  'january february march april may june july august september october november december ' +
  'sunday monday tuesday wednesday thursday friday saturday'
const nameTreatments = new Map([
  ['', 1],
  ['130:i 131:i 17f:s', 2],
  ['49:\u0131 130:i 17f:s', 3],
  ['131:i 17f:s fb05:st fb06:st', 4],
])
const treatments = new Map()
function nameTreatment(name, table) {
  if (treatments.has(table)) return treatments.get(table)
  const image = (point, kind) => table.strings.get(point)?.[kind] ?? [mapped(table, point)[kind]]
  const letters = []
  for (const point of new Set([
    ...Array.from({ length: 128 }, (_, point) => point),
    ...table.cases.keys(),
    ...table.strings.keys(),
  ])) {
    const upper = image(point, 1)
    const folded = String.fromCodePoint(...upper.flatMap((point) => image(point, 0)))
    if (
      point < 128
        ? folded !== String.fromCharCode(point).toLowerCase()
        : calendarNames.includes(folded)
    )
      letters.push([point, folded])
  }
  const key = letters
    .sort(([a], [b]) => a - b)
    .map(([point, folded]) => `${point.toString(16)}:${folded}`)
    .join(' ')
  const treatment = nameTreatments.get(key)
  if (!treatment)
    throw new Error(`${name} maps names in ${table.locales[0]} in a way of its own: ${key}`)
  treatments.set(table, treatment)
  return treatment
}

// Each table once, as what it changes in another, the one that leaves the least to say: the first is
// one without any character, and what a table changes stands after it.
function chained(tables, pack) {
  const order = [{ table: tables[0], base: 0 }]
  const costs = new Map(tables.map((table) => [table, { base: 0, text: pack(table, tables[0]) }]))
  costs.delete(tables[0])
  while (costs.size) {
    const [table, { base, text }] = [...costs].sort(
      ([, a], [, b]) => a.text.length - b.text.length,
    )[0]
    costs.delete(table)
    order.push({ table, base, text })
    for (const [other, known] of costs) {
      const next = pack(other, table)
      if (next.length < known.text.length) costs.set(other, { base: order.length - 1, text: next })
    }
  }
  return order
}
const distinct = (values, text) => [
  ...new Map(values.map((value) => [text(value), value])).values(),
]
const empty = { classes: new Uint16Array(lastPoint + 1), cases: new Map() }
const commons = [empty, ...releases.map(({ tables }) => tables[0])]
const classesText = ({ classes }) => runs(classes).map(Object.values).join()
const casesText = ({ cases }) => [...cases].sort(([a], [b]) => a - b).join()
const classTables = chained(distinct(commons, classesText), (table, base) =>
  packClassChanges(table.classes, base.classes),
)
const caseTables = chained(distinct(commons, casesText), packCaseChanges)

// Characters whose case is not the table's: each run of them after its distance from the end of the
// one before, with one less than how many there are, and for the lower, the upper, the title and the
// folded case how many characters it has and the distance of each.
function packStrings(strings) {
  const points = [...strings.keys()].sort((a, b) => a - b)
  const distances = (point) =>
    strings
      .get(point)
      .map((text) => number(text.length) + text.map((to) => signed(to - point)).join(''))
      .join('')
  let text = ''
  let end = 0
  for (let index = 0; index < points.length;) {
    const point = points[index]
    let run = 1
    while (points[index + run] === point + run && distances(point + run) === distances(point)) run++
    text += number(point - end) + number(run - 1) + distances(point)
    index += run
    end = point + run
  }
  return text
}
const packRuns = (found) =>
  found
    .map(
      ([first, last], index) => number(first - (found[index - 1]?.[1] ?? 0)) + number(last - first),
    )
    .join('')
const stringTables = [['', '', '']]
const place = (tables, table) => {
  const found = tables.findIndex((other) => String(other) === String(table))
  return found >= 0 ? found : tables.push(table) - 1
}
const stringsOf = ({ strings, ignorable, cased }) =>
  place(stringTables, [packStrings(strings), packRuns(ignorable), packRuns(cased)])

// Each difference from a common table once: the classes, the cases, the characters it leaves open, the
// place of the characters whose case is another, and how it treats the letters of a name. The first
// is none.
const differences = [['', '', '', 0, 2]]

// What every release of a source makes of ASCII, and of what that is mapped to, is what one that is
// not held is taken to make of it: the newest one's, but for the characters two releases differ in.
function shared(source, locale) {
  const newest = source.releases.at(-1).tables[0]
  const tables = source.releases.flatMap((release) =>
    release.tables.filter((table) => table.locales.includes(locale)),
  )
  const last = tables.at(-1)
  const same = (read) => tables.every((table) => read(table) === read(last))
  const classes = newest.classes.slice()
  const cases = new Map(newest.cases)
  let open = ''
  for (let point = 1; point < 128; point++) {
    const images = mapped(last, point)
    if (tables.some(({ strings }) => strings.has(point)))
      throw new Error(`${source.name} has another case of ${point} in ${locale}`)
    if (
      !same((table) => String(mapped(table, point))) ||
      !images.every((image) => same((table) => table.classes[image] & alphanumeric))
    )
      // A character in another case is one that others are matched by.
      return [
        '',
        '',
        String.fromCharCode(...Array.from({ length: 127 }, (_, index) => index + 1)),
        0,
        0,
      ]
    if (!same((table) => table.classes[point])) {
      open += String.fromCharCode(point)
      continue
    }
    for (const character of [point, ...images]) {
      classes[character] = last.classes[character]
      cases.set(character, mapped(last, character))
    }
  }
  // Of a name's letters too, ASCII alone is told, as in Turkish or as in C.
  const names = new Set(tables.map((table) => (nameTreatment(source.name, table) === 3 ? 6 : 5)))
  return [
    packClassChanges(classes, newest.classes),
    packCaseChanges({ cases }, newest),
    open,
    0,
    names.size === 1 ? [...names][0] : 0,
  ]
}

// The libraries, each source's after one that stands for a version of it that is not known.
const libraries = sources.flatMap(({ name, releases }) => [
  { name, source: name, table: releases.at(-1).tables[0] },
  ...releases.map((release) => ({ ...release, table: release.tables[0] })),
])
const libraryAt = (name) => libraries.findIndex((library) => library.name === name)
const tableAt = (tables, table, text) =>
  tables.findIndex((other) => text(other.table) === text(table))

// The locales by the differences they have in each library of their source: one more than its place,
// or 0 where the release has no such locale.
const groups = new Map()
const packed = new Map()
const changes = (name, table, base) => {
  if (!packed.has(table))
    packed.set(
      table,
      place(differences, [
        packClassChanges(table.classes, base.classes),
        packCaseChanges(table, base),
        '',
        stringsOf(table),
        nameTreatment(name, table),
      ]),
    )
  return packed.get(table)
}
const names = (source) =>
  [
    ...new Set(source.releases.flatMap(({ tables }) => tables.flatMap(({ locales }) => locales))),
  ].sort()
for (const source of sources)
  for (const locale of names(source)) {
    const row = [place(differences, shared(source, locale)) + 1]
    for (const { name, tables } of source.releases) {
      const table = tables.find(({ locales }) => locales.includes(locale))
      row.push(table ? changes(name, table, tables[0]) + 1 : 0)
    }
    const tables = row.map(number).join('')
    const key = `${source.name} ${tables}`
    const group = groups.get(key) ?? { source: libraryAt(source.name), tables, locales: [] }
    groups.set(key, { ...group, locales: [...group.locales, locale] })
  }
// The locales whose name stands for UTF-8 without saying so, in every release that has them.
const unnamed = sources.flatMap((source) =>
  names(source).filter((locale) =>
    source.releases.every(
      (release) =>
        release.unnamed.includes(locale) ||
        !release.tables.some(({ locales }) => locales.includes(locale)),
    ),
  ),
)
// Every locale of musl and of PostgreSQL orders text by its code points, and of glibc C.UTF-8 alone,
// from some release on.
const codepoint = releases.filter(({ name, source, codepoint }) => {
  if (String(codepoint) !== (source === 'glibc' ? 'C' : '*') && codepoint.length)
    throw new Error(`${name} orders ${codepoint} by code point`)
  return source === 'glibc' && codepoint.length
})

const rustText = (value) =>
  typeof value === 'number'
    ? String(value)
    : `"${value.replace(/["\\\x00-\x1f\x7f]/g, (character) =>
        character === '"' || character === '\\'
          ? `\\${character}`
          : `\\x${character.charCodeAt(0).toString(16).padStart(2, '0')}`,
      )}"`
const constant = (name, type, values) =>
  `const ${name}: &[${type}] = &[\n${values.map((value) => `    ${rustText(value)},\n`).join('')}];\n`
const listed = (values) => ` ${values.join(' ')} `
const server = libraryAt('postgresql')
const versionNumber = ({ release }) => parts(release)[0] * 10000 + parts(release)[1]
const constants = {
  CTYPE_LIBRARIES: ['&str', libraries.map(({ name }) => name)],
  CTYPE_LIBRARY_SOURCES: ['usize', libraries.map(({ source }) => libraryAt(source))],
  CTYPE_LIBRARY_CLASSES: [
    'usize',
    libraries.map(({ table }) => tableAt(classTables, table, classesText)),
  ],
  CTYPE_LIBRARY_CASES: [
    'usize',
    libraries.map(({ table }) => tableAt(caseTables, table, casesText)),
  ],
  CTYPE_CODEPOINT_LIBRARIES: ['&str', codepoint.map(({ name }) => name)],
  CTYPE_SERVER_VERSIONS: ['i32', sources.at(-1).releases.map(versionNumber)],
  CTYPE_LOCALES: ['&str', [...groups.values()].map(({ locales }) => listed(locales))],
  CTYPE_LOCALE_SOURCES: ['usize', [...groups.values()].map(({ source }) => source)],
  CTYPE_LOCALE_TABLES: ['&str', [...groups.values()].map(({ tables }) => tables)],
  CTYPE_UNNAMED_LOCALES: ['&str', [listed(unnamed)]],
  CTYPE_CHANGED_CLASSES: ['&str', differences.map(([classes]) => classes)],
  CTYPE_CHANGED_CASES: ['&str', differences.map(([, cases]) => cases)],
  CTYPE_OPEN_CHARACTERS: ['&str', differences.map(([, , open]) => open)],
  CTYPE_CHANGED_STRINGS: ['usize', differences.map(([, , , strings]) => strings)],
  CTYPE_CHANGED_NAMES: ['i32', differences.map(([, , , , names]) => names)],
  CTYPE_CLASS_MASKS: ['usize', masks],
  CTYPE_CLASS_BASES: ['usize', classTables.map(({ base }) => base)],
  CTYPE_CLASS_TABLES: ['&str', classTables.map(({ text }) => text ?? '')],
  CTYPE_CASE_BASES: ['usize', caseTables.map(({ base }) => base)],
  CTYPE_CASE_TABLES: ['&str', caseTables.map(({ text }) => text ?? '')],
  CTYPE_STRING_TABLES: ['&str', stringTables.map(([strings]) => strings)],
  CTYPE_WORD_IGNORABLE: ['&str', stringTables.map(([, ignorable]) => ignorable)],
  CTYPE_WORD_CASED: ['&str', stringTables.map(([, , cased]) => cased)],
  CTYPE_WORD_BEGUN: [
    'usize',
    libraries.map(({ tables }) => (tables?.some(({ begun }) => begun) ? 1 : 0)),
  ],
}
const evaluatorTables = `// Generated by tools/character-types/generate.mjs.
// The place among the libraries of a version of PostgreSQL that is not known.
const CTYPE_SERVER_PLACE: usize = ${server};
${Object.entries(constants)
  .map(([name, [type, values]]) => constant(name, type, values))
  .join('')}`

// Characters that tell a source's common tables from each other by whether they are alphanumeric: few
// of them, none with a case, and for each release what initcap makes of an x after each of them.
function telling({ releases }) {
  const tables = distinct(
    releases.map(({ tables: [table] }) => table),
    classesText,
  )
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
  const answers = releases.map(({ source, release, tables: [table] }) => ({
    source,
    release,
    answer: points.map((point) => is(table, point)).join(''),
  }))
  // glibc tells its version, and one of its tables is told from others of that version alone.
  for (const one of answers)
    for (const other of answers)
      if (
        other !== one &&
        other.answer === one.answer &&
        (one.source !== 'glibc' || String(parts(other.release)) === String(parts(one.release)))
      )
        throw new Error(`No character tells ${one.release} from ${other.release}`)
  return {
    points: points.join(' '),
    answers: answers.map(({ release, answer }) => `${release}=${answer}`).join(' '),
  }
}
const query = new URL('crates/pgsid/src/connection.sql', root)
let connectionQuery = readFileSync(query, 'utf8')
for (const source of sources.slice(0, -1)) {
  const { points, answers } = telling(source)
  for (const [tag, value] of [
    [`${source.name} characters`, points],
    [`${source.name} releases`, answers],
  ]) {
    const pattern = new RegExp(`'[^']*'(?= /\\* ${tag} \\*/)`)
    if (!pattern.test(connectionQuery)) throw new Error(`connection.sql has no ${tag}`)
    connectionQuery = connectionQuery.replace(pattern, `'${value}'`)
  }
}

// PostgreSQL's own version is a setting of its own.
const settable = libraries.filter(({ source }) => source !== 'postgresql')
const heading = 'Generated by tools/character-types/generate.mjs. The C libraries whose classes and'
const lines = (indent) => settable.map(({ name }) => `${indent}"${name}",\n`).join('')
const outputs = [
  ['crates/check-evaluator/src/operations/pg_catalog/ctype_tables.generated.rs', evaluatorTables],
  ['crates/pgsid/src/connection.sql', connectionQuery],
  [
    'packages/runtime/src/character-libraries.ts',
    `// ${heading}\n// mappings the evaluator holds, and one of each whose version is not known.\nexport const characterLibraries = [\n${lines('  ').replaceAll('"', "'")}] as const\n`,
  ],
  [
    'go/character_libraries.go',
    `// Code generated by tools/character-types/generate.mjs. DO NOT EDIT.\n\npackage pgsid\n\n// The C libraries whose classes and mappings the evaluator holds, and one of each whose version is not\n// known.\nfunc characterLibraries() []string {\n\treturn []string{\n${lines('\t\t')}\t}\n}\n`,
  ],
  [
    'crates/pgsid/src/character_libraries.rs',
    `// ${heading}\n// mappings the evaluator holds, and one of each whose version is not known.\npub(crate) const CHARACTER_LIBRARIES: &[&str] = &[\n${lines('    ')}];\n`,
  ],
]
for (const [path, content] of outputs) {
  const url = new URL(path, root)
  if (!process.argv.includes('--check')) writeFileSync(url, content)
  else if (readFileSync(url, 'utf8') !== content)
    throw new Error(`${path} is stale; run tools/character-types/generate.mjs`)
}

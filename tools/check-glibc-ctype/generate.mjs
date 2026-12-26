import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

// Packs the measured character classes and case mappings of each glibc version into the evaluator's
// tables. A number is written in base 32, its last digit from ']' on and those before it from '(' on.
const measured = new URL('../../vendor/glibc-ctype/', import.meta.url)
const output = new URL(
  '../../crates/check-evaluator/src/operations/pg_catalog/ctype_tables.generated.rs',
  import.meta.url,
)
const lastPoint = 0x10ffff

function number(value) {
  let text = String.fromCharCode(93 + (value % 32))
  for (value = Math.floor(value / 32); value; value = Math.floor(value / 32))
    text = String.fromCharCode(40 + (value % 32)) + text
  return text
}
const signed = (value) => number(value < 0 ? -2 * value - 1 : 2 * value)

function read(name) {
  const file = { classes: [], cases: new Map() }
  let section
  for (const line of readFileSync(new URL(name, measured), 'utf8').trimEnd().split('\n')) {
    if (line === 'classes' || line === 'cases') section = line
    else if (section === undefined) {
      const [key, ...values] = line.split(' ')
      file[key] = values
    } else {
      const [first, second, third] = line.split(' ').map((part) => parseInt(part, 16))
      if (section === 'cases') file.cases.set(first, [second, third])
      else file.classes.push({ first, last: second, classes: third })
    }
  }
  return file
}

// The classes a server gives a character, one bit each in the order of a character profile's:
// PostgreSQL decides ascii, blank, cntrl and xdigit itself, and a word character is an alphanumeric
// one or an underscore.
function profileClasses(point, classes) {
  const has = (bit) => (classes >> bit) & 1
  const character = String.fromCharCode(point)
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

const masks = []
// Runs of characters in the same classes: the place of the classes in the list, and one less than
// how many characters.
function packClasses(runs) {
  const merged = []
  const append = (first, last, mask) => {
    const previous = merged.at(-1)
    if (previous?.mask === mask) previous.last = last
    else merged.push({ first, last, mask })
  }
  for (const { first, last, classes } of runs) {
    for (let point = first; point <= Math.min(last, 0xa0); point++)
      append(point, point, profileClasses(point, classes))
    if (last > 0xa0) append(Math.max(first, 0xa1), last, profileClasses(0xa1, classes))
  }
  if (merged[0].first !== 0 || merged.at(-1).last !== lastPoint)
    throw new Error('The measured classes do not cover every character')
  return merged
    .map(({ first, last, mask }) => {
      if (!masks.includes(mask)) masks.push(mask)
      return number(masks.indexOf(mask)) + number(last - first)
    })
    .join('')
}

// Runs of characters with another case, each after its distance from the end of the one before:
// an even number is twice one less than how many pairs of an upper and a lower case follow each
// other, and an odd one is one more than twice one less than how many characters have their lower
// and their upper case at the two distances that follow it.
function packCases(cases) {
  const points = [...cases.keys()]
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
    const distances = (at) => cases.get(points[at]).map((mapped) => mapped - points[at])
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

const files = readdirSync(measured)
  .filter((name) => name.endsWith('.txt'))
  .sort()
  .map(read)
const place = (tables, table) => {
  if (!tables.includes(table)) tables.push(table)
  return tables.indexOf(table)
}
const classTables = []
const caseTables = []
const libraries = files.map((file) => {
  const [major, minor] = file.library[0].split('.').map(Number)
  return {
    name: `glibc ${file.library[0]}`,
    classes: place(classTables, packClasses(file.classes)),
    cases: place(caseTables, packCases(file.cases)),
    // C.UTF-8 is glibc's own from 2.35 on, and before it each distribution's.
    alike: file.alike.filter((name) => name !== 'C.UTF-8' || major > 2 || minor >= 35),
  }
})

// A locale whose ASCII differs in any version is left out of every one's.
const every = (kind) => new Set(files.flatMap((file) => file[kind]))
const others = every('other')
const locales = [...every('alike'), ...every('ascii')].filter((name) => !others.has(name))
const listed = (names) =>
  ` ${[...new Set(names.map((name) => name.replace('.UTF-8', '')))].sort().join(' ')} `

const constant = (name, type, values) =>
  `const ${name}: &[${type}] = &[\n${values.map((value) => `    ${JSON.stringify(value)},\n`).join('')}];\n`
const generated = `// Generated by tools/check-glibc-ctype/generate.mjs.
${constant(
  'CTYPE_LIBRARIES',
  '&str',
  libraries.map((library) => library.name),
)}${constant(
  'CTYPE_LIBRARY_LACKS',
  '&str',
  libraries.map((library) => listed(locales.filter((name) => !library.alike.includes(name)))),
)}${constant(
  'CTYPE_LIBRARY_CLASSES',
  'usize',
  libraries.map((library) => library.classes),
)}${constant(
  'CTYPE_LIBRARY_CASES',
  'usize',
  libraries.map((library) => library.cases),
)}${constant('CTYPE_LOCALES', '&str', [listed(locales)])}${constant('CTYPE_CLASS_MASKS', 'usize', masks)}${constant(
  'CTYPE_CLASS_TABLES',
  '&str',
  classTables,
)}${constant('CTYPE_CASE_TABLES', '&str', caseTables)}`

if (process.argv.includes('--check')) {
  if (readFileSync(output, 'utf8') !== generated)
    throw new Error('The glibc tables are stale; run tools/check-glibc-ctype/generate.mjs')
} else writeFileSync(output, generated)

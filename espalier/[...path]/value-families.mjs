export const description = 'every family of values has its three languages and their tests'
export const guidance = `
\`families\` gives each family of types its modules in Rust, Go and TypeScript, and its suite; the suite
runs them against PostgreSQL. A new value module joins a family here, so a type in one language alone
fails the check. \`shared\` names the modules that hold no values: what the families of one language
have in common.
`
export const aggregate = true
export const targets = [
  'crates/pgsid/src/*.rs',
  'go/*.go',
  'packages/runtime/src/*.ts',
  'tests/{unit,sql-semantics}/*.test.ts',
]

const parity = (name) => `tests/sql-semantics/${name}.test.ts`
const families = {
  aclitem: {
    rust: ['aclitem'],
    go: ['aclitem'],
    typescript: ['aclitem'],
    suites: [parity('system-values')],
  },
  arrays: {
    rust: ['array'],
    go: [
      'array',
      'array_choice',
      'array_codec',
      'array_element',
      'array_types',
      'array_unions',
      'boxarray',
    ],
    typescript: ['array'],
    suites: [
      parity('go-arrays'),
      parity('rust-arrays'),
      'tests/unit/typescript-array-values.test.ts',
    ],
  },
  'bit strings': {
    rust: ['bits'],
    go: ['bits'],
    typescript: ['bits'],
    suites: [parity('bit-values')],
  },
  '"char"': {
    rust: ['internal_char'],
    go: ['char'],
    typescript: ['char'],
    suites: [parity('system-values')],
  },
  composites: {
    rust: ['composite'],
    go: ['composite'],
    typescript: ['composite'],
    suites: [
      parity('go-composite-values'),
      parity('rust-composite-values'),
      parity('typescript-composite-values'),
    ],
  },
  dates: {
    rust: ['date'],
    go: ['date'],
    typescript: ['date'],
    suites: [parity('date-time-values')],
  },
  domains: {
    rust: ['domain'],
    go: ['domain'],
    typescript: ['check-refinements'],
    suites: [
      parity('go-domain-values'),
      parity('rust-domain-values'),
      parity('typescript-domain-values'),
    ],
  },
  enums: {
    rust: ['enumeration'],
    go: ['enum'],
    typescript: ['enum-codec'],
    suites: [
      parity('go-enum-values'),
      parity('rust-enum-values'),
      parity('typescript-enum-values'),
    ],
  },
  'external types': {
    rust: ['external'],
    go: ['external'],
    typescript: ['external'],
    suites: [
      parity('go-external-types'),
      parity('rust-external-types'),
      parity('typescript-external-types'),
    ],
  },
  geometry: {
    rust: ['geometry'],
    go: ['geometry'],
    typescript: [
      'box',
      'circle',
      'geometry',
      'geometry-points',
      'line',
      'lseg',
      'path',
      'point',
      'polygon',
    ],
    suites: [parity('geometry-values')],
  },
  identifiers: {
    rust: ['identifiers'],
    go: ['identifiers'],
    typescript: [],
    suites: [parity('system-values')],
  },
  intervals: {
    rust: ['interval'],
    go: ['interval'],
    typescript: ['interval'],
    suites: [parity('interval-values')],
  },
  json: {
    rust: ['json'],
    go: ['json', 'jsonb', 'json_state'],
    typescript: ['json', 'json-schema', 'json-schema-values'],
    suites: [parity('json-values')],
  },
  jsonpath: {
    rust: ['jsonpath'],
    go: ['jsonpath'],
    typescript: ['jsonpath'],
    suites: [parity('text-search-values')],
  },
  'literal sets': {
    rust: ['literal_set'],
    go: ['literal_set'],
    typescript: [],
    suites: [
      parity('go-literal-sets'),
      parity('rust-literal-sets'),
      parity('typescript-literal-sets'),
    ],
  },
  'MAC addresses': {
    rust: ['macaddr'],
    go: ['macaddr'],
    typescript: ['mac-address', 'macaddr', 'macaddr8'],
    suites: [parity('network-values')],
  },
  money: {
    rust: ['money'],
    go: ['money'],
    typescript: ['money'],
    suites: [parity('money-values')],
  },
  network: {
    rust: ['network'],
    go: ['network'],
    typescript: ['cidr', 'inet', 'network'],
    suites: [parity('network-values')],
  },
  numeric: {
    rust: ['numeric'],
    go: ['numeric'],
    typescript: ['numeric'],
    suites: [parity('numeric-values')],
  },
  'OID aliases': {
    rust: ['oid_aliases'],
    go: ['oid_aliases'],
    typescript: ['oid-aliases'],
    suites: [parity('system-values')],
  },
  positions: {
    rust: ['positions'],
    go: ['positions'],
    typescript: ['pg-lsn', 'tid'],
    suites: [parity('system-values')],
  },
  ranges: {
    rust: ['range'],
    go: ['range', 'range_types'],
    typescript: ['range'],
    suites: [
      parity('go-range-values'),
      parity('rust-range-values'),
      parity('typescript-range-values'),
    ],
  },
  refcursor: {
    rust: ['refcursor'],
    go: ['refcursor'],
    typescript: ['refcursor'],
    suites: [parity('system-values')],
  },
  snapshots: {
    rust: ['snapshots'],
    go: ['snapshots'],
    typescript: ['snapshots'],
    suites: [parity('system-values')],
  },
  text: {
    rust: ['text_values'],
    go: ['text_values'],
    typescript: [],
    suites: [parity('text-values')],
  },
  'text search': {
    rust: ['text_search'],
    go: ['text_search', 'tsquery', 'tsvector'],
    typescript: ['text-search-value', 'tsquery', 'tsvector'],
    suites: [parity('text-search-values')],
  },
  times: {
    rust: ['clock'],
    go: ['time'],
    typescript: ['time', 'timetz'],
    suites: [parity('date-time-values')],
  },
  timestamps: {
    rust: ['timestamp'],
    go: ['timestamp', 'timestamptz'],
    typescript: ['timestamp', 'timestamptz', 'timestamptz-constructors'],
    suites: [parity('timestamp-values')],
  },
  uuid: { rust: ['uuid'], go: ['uuid'], typescript: ['uuid'], suites: [parity('uuid-values')] },
  vectors: {
    rust: ['vectors'],
    go: ['vectors'],
    typescript: ['vectors'],
    suites: [parity('system-values')],
  },
  xml: { rust: ['xml'], go: ['xml'], typescript: ['xml'], suites: [parity('xml-values')] },
}
// Families one language has no class for, because its own values serve.
const native = {
  identifiers: 'typescript',
  'literal sets': 'typescript',
  text: 'typescript',
}
const shared = {
  rust: 'character_libraries check client collation connection element error evaluator-values expression held json_numbers lib server_encoding setting_arguments settings temporal text_arguments text_form unanswered unwrap values version wrap',
  go: 'character_libraries check codecs collation connection connection_query expression null range_codec server_encoding setting_arguments settings system_codecs text_arguments text_encoding version wrap',
  typescript:
    'character-libraries codecs connection connection-query container-text element-type expression float-text held-form index json-text jsonpath-text parameter-parts queryable runtime server-encoding setting-arguments settings snapshot-text text-arguments text-encoding unanswered vector-text version wraps xml-text',
}
const languages = {
  rust: { path: (name) => `crates/pgsid/src/${name}.rs`, module: /^crates\/pgsid\/src\/(.+)\.rs$/ },
  go: { path: (name) => `go/${name}.go`, module: /^go\/(.+?)(?<!_test)\.go$/ },
  typescript: {
    path: (name) => `packages/runtime/src/${name}.ts`,
    module: /^packages\/runtime\/src\/(.+?)\.ts$/,
  },
}

export async function lint({ matches, emit }) {
  const paths = new Set(matches.map(({ path }) => path))
  for (const [language, { path, module }] of Object.entries(languages)) {
    const placed = new Set(shared[language].split(' '))
    for (const [family, members] of Object.entries(families)) {
      const names = members[language]
      if (names.length === 0 && native[family] !== language)
        emit({ code: 'missing_language', message: `${family} have no ${language} module` })
      for (const name of names) {
        placed.add(name)
        if (!paths.has(path(name)))
          emit({ code: 'missing_language', message: `${family}: ${path(name)} is not here` })
      }
    }
    for (const name of shared[language].split(' '))
      if (!paths.has(path(name)))
        emit({
          code: 'stale_shared_module',
          message: `the value-families rule names ${path(name)}, which is not here`,
        })
    for (const file of paths) {
      const name = module.exec(file)?.[1]
      if (name === undefined || placed.has(name)) continue
      // A codec belongs to the family whose name it starts with.
      if (language === 'typescript' && name.endsWith('-codec')) continue
      emit({
        code: 'unplaced_value_module',
        path: file,
        message:
          'name the family of the module in the value-families rule, with its other languages and its suite, or name it as shared',
      })
    }
  }
  for (const [family, { suites }] of Object.entries(families))
    for (const suite of suites.length ? suites : [undefined])
      if (!paths.has(suite))
        emit({ code: 'missing_suite', message: `${family}: ${suite ?? 'a suite'} is not here` })
}

import type { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import type { ExtensionStubSource, SqlDiagnostic } from '../errors.js'
import type { NotedFacts } from '../catalog/types.js'
import { getStatements, parseSql } from '../ast.js'
import { quoteIdentifier, quoteLiteral } from '../extensions/stub-file.js'
import {
  ClaimError,
  claimOf,
  columnDimensions,
  columnShape,
  domainDimensions,
  resultShape,
} from './claims.js'
import { excludes } from './kinds.js'
import { readNotes, type FileStatement, type Note, type StatementNotes } from './read-notes.js'

/** The file a note stands in: a file applied as a migration is, or the stub of an extension. */
export type NotedFile = { readonly migrationIndex: number } | { readonly stub: ExtensionStubSource }

interface PlacedNote {
  readonly note: Note
  readonly file: NotedFile
}

/** Notes that were written together, with what their conditions are read under. */
interface NoteSet {
  readonly notes: readonly PlacedNote[]
  /** The names the result's columns had where the notes were written, by their position. */
  readonly names: ReadonlyMap<number, string>
  readonly searchPath: string
}

/** The notes of a function or a view, one set for each place that declares it. */
interface Noted {
  readonly sets: readonly NoteSet[]
  state: string
}

/** A note of a column or a domain, with the name the column had where it was written. */
interface NoteUnder extends PlacedNote {
  readonly name: string
  readonly searchPath: string
}

interface NotedColumn {
  readonly notes: readonly NoteUnder[]
  readonly type: string
}

/** A `@json` of a column that is there, for the reader that knows the schemas. */
export interface JsonNote {
  readonly name: string
  readonly column: string
  readonly at: Pick<SqlDiagnostic, 'migrationIndex' | 'stub' | 'range'>
}

/** A claim of a function or view with its place, for the reader that knows what its body says. */
export interface PlacedClaim {
  /** The function as the snapshot has it, `schema.name(types)`, or the view's `schema.name`. */
  readonly of: string
  readonly claim: string
  /** What the note says, as written. */
  readonly written: string
  readonly at: Pick<SqlDiagnostic, 'migrationIndex' | 'stub' | 'range'>
}

export interface SettledNotes {
  readonly diagnostics: readonly SqlDiagnostic[]
  readonly facts: NotedFacts
  readonly json: readonly JsonNote[]
  readonly claims: readonly PlacedClaim[]
}

const internal = (message: string) => ({ source: 'internal' as const, error: new Error(message) })

const FUNCTION_STATE = `p.ctid::text || ' ' || pg_catalog.md5(
  pg_catalog.concat_ws('|', p.prosrc, p.probin, p.prosqlbody::text))`

/**
 * Follows the objects that notes are written for while a project's files are applied. An object is
 * its OID, so a renamed one keeps its notes and a dropped one takes them along; one that is defined
 * anew has the notes of its new definition alone.
 */
export class NoteBook {
  private readonly diagnostics: SqlDiagnostic[] = []
  private readonly functions = new Map<number, Noted>()
  private readonly views = new Map<number, Noted>()
  private readonly columns = new Map<string, NotedColumn>()
  private readonly domains = new Map<number, readonly NoteUnder[]>()
  /** Where each note stands, for a message about two. */
  private readonly places = new WeakMap<Note, string>()
  private readonly installed = new Set<string>()
  /** The functions of the name a statement creates, before it. */
  private before: ReadonlyMap<number, string> = new Map()

  constructor(
    private readonly stubs: readonly (ExtensionStubSource & { readonly text: Buffer })[],
    private readonly pathOf: (index: number) => string = (index) => `file ${index}`,
  ) {}

  /** Reads the notes of a file, by the index of its statements. */
  async read(
    source: Buffer,
    statements: readonly FileStatement[],
    file: NotedFile,
  ): Promise<ReadonlyMap<number, StatementNotes>> {
    const notes = await readNotes(source, statements)
    for (const { start, end, message, severity } of notes.faults)
      this.report(file, { start, end }, message, severity)
    const path = 'stub' in file ? file.stub.path : this.pathOf(file.migrationIndex)
    for (const { above, beside } of notes.statements.values())
      for (const note of [...above, ...beside.map((item) => item.note)]) {
        const before = source.subarray(0, note.range.start).toString('latin1')
        this.places.set(note, `${path}:${before.split('\n').length}`)
      }
    return notes.statements
  }

  async beforeStatement(pg: PGlite, stmt: Node, notes: StatementNotes | undefined): Promise<void> {
    const name = notes?.above.length ? createdFunction(stmt) : null
    this.before = name === null ? new Map() : await functionsNamed(pg, name)
  }

  async afterStatement(
    pg: PGlite,
    stmt: Node,
    notes: StatementNotes | undefined,
    file: NotedFile,
  ): Promise<void> {
    await this.follow(pg, stmt)
    for (const stub of this.stubs) if ('CreateExtensionStmt' in stmt) await this.install(pg, stub)
    if (!notes) return
    const placed = notes.above.map((note) => ({ note, file }))
    const name = createdFunction(stmt)
    if (placed.length && name !== null) {
      const made = [...(await functionsNamed(pg, name))].filter(
        ([oid, state]) => this.before.get(oid) !== state,
      )
      for (const [oid] of made) await this.noteFunction(pg, oid, placed)
    }
    const view = createdView(stmt)
    if (placed.length && view) {
      const oid = await relationOid(pg, view)
      if (oid !== null) await this.noteView(pg, oid, placed)
    }
    const table = notes.beside.length ? definedTable(stmt) : null
    if (table) await this.noteColumns(pg, table, notes.beside, file)
    const domain = placed.length ? createdDomain(stmt) : null
    const made = domain && (await domainOid(pg, domain))
    if (made) await this.noteDomain(pg, made, placed)
  }

  /** Adds the notes of a statement that declares again an object that is there. */
  async noteAgain(
    pg: PGlite,
    oid: number,
    stmt: Node,
    notes: StatementNotes,
    file: NotedFile,
  ): Promise<void> {
    const placed = notes.above.map((note) => ({ note, file }))
    if (placed.length && createdFunction(stmt)) await this.noteFunction(pg, oid, placed, true)
    else if (placed.length && createdView(stmt)) await this.noteView(pg, oid, placed, true)
    else if (placed.length && createdDomain(stmt)) await this.noteDomain(pg, oid, placed)
    if (notes.beside.length) await this.noteColumns(pg, { oid }, notes.beside, file, true)
  }

  // The notes that go with those an object has, and an error for each of the others.
  private compatible<T extends PlacedNote>(had: readonly PlacedNote[], added: readonly T[]): T[] {
    return added.filter(({ note, file }) => {
      const other = had.find((item) => excludes(item.note.word, note.word))
      if (other)
        this.report(
          file,
          note.range,
          `@${note.word}: the object has ${other.note.word === note.word ? 'one' : `@${other.note.word}`} already, at ${this.places.get(other.note)}`,
        )
      return !other
    })
  }

  private async noteFunction(pg: PGlite, oid: number, notes: readonly PlacedNote[], again = false) {
    this.functions.set(oid, {
      sets: await this.setsOf(pg, 'function', oid, notes, again ? this.functions.get(oid) : null),
      state: (await functionStates(pg, [oid])).get(oid) ?? '',
    })
  }

  private async noteView(pg: PGlite, oid: number, notes: readonly PlacedNote[], again = false) {
    this.views.set(oid, {
      sets: await this.setsOf(pg, 'view', oid, notes, again ? this.views.get(oid) : null),
      state: (await viewStates(pg, [oid])).get(oid) ?? '',
    })
  }

  private async setsOf(
    pg: PGlite,
    kind: 'function' | 'view',
    oid: number,
    added: readonly PlacedNote[],
    before: Noted | null | undefined,
  ): Promise<readonly NoteSet[]> {
    const shape = await resultShape(pg, kind, oid)
    const sets = before?.sets ?? []
    const notes = this.compatible(
      sets.flatMap((set) => set.notes),
      added,
    )
    const names = new Map(shape.columns.map((column) => [column.position, column.name]))
    return [...sets, { notes, names, searchPath: await searchPathOf(pg) }]
  }

  private async noteDomain(pg: PGlite, oid: number, added: readonly PlacedNote[]) {
    const before = this.domains.get(oid) ?? []
    const searchPath = await searchPathOf(pg)
    const notes = this.compatible(before, added)
    this.domains.set(oid, [
      ...before,
      ...notes.map((item) => ({ ...item, name: 'value', searchPath })),
    ])
  }

  private async noteColumns(
    pg: PGlite,
    table: TableName,
    beside: StatementNotes['beside'],
    file: NotedFile,
    again = false,
  ) {
    const oid = await relationOid(pg, table)
    if (oid === null) return
    const { rows } = await pg.query<{ name: string; position: number; type: string }>(
      `SELECT attname AS name, attnum::int AS position, atttypid::text AS type
       FROM pg_catalog.pg_attribute WHERE attrelid = $1 AND attnum > 0 AND NOT attisdropped`,
      [oid],
    )
    const searchPath = await searchPathOf(pg)
    for (const name of new Set(beside.map((item) => item.column))) {
      const column = rows.find((row) => row.name === name)
      if (!column) continue
      const key = `${oid}.${column.position}`
      const notes = beside
        .filter((item) => item.column === name)
        .map(({ note }) => ({ note, file, name, searchPath }))
      const before = this.columns.get(key)?.notes ?? []
      // A later note of a migration takes the place of an earlier one of its word.
      const all = again
        ? [...before, ...this.compatible(before, notes)]
        : [
            ...before.filter((item) => !notes.some(({ note }) => note.word === item.note.word)),
            ...notes,
          ]
      this.columns.set(key, { notes: all, type: column.type })
    }
  }

  // What a statement did to the objects that have notes, whatever it was.
  private async follow(pg: PGlite, stmt: Node): Promise<void> {
    if (this.functions.size) {
      const states = await functionStates(pg, [...this.functions.keys()])
      const creates = createdFunction(stmt) !== null
      for (const [oid, noted] of this.functions) {
        const state = states.get(oid)
        const body = (text: string) => text.slice(text.indexOf(' '))
        if (state === undefined) this.functions.delete(oid)
        else if (state === noted.state) continue
        else if (creates || body(state) !== body(noted.state)) this.functions.delete(oid)
        else noted.state = state
      }
    }
    if (this.views.size) {
      const states = await viewStates(pg, [...this.views.keys()])
      const named = createdView(stmt)
      const defined = named ? await relationOid(pg, named) : null
      for (const [oid, noted] of this.views)
        if (states.get(oid) !== noted.state || oid === defined) this.views.delete(oid)
    }
    if (this.domains.size) {
      const { rows } = await pg.query<{ oid: number }>(
        'SELECT oid FROM pg_catalog.pg_type WHERE oid = ANY($1::oid[])',
        [[...this.domains.keys()]],
      )
      for (const oid of this.domains.keys())
        if (!rows.some((row) => row.oid === oid)) this.domains.delete(oid)
    }
    if (this.columns.size) {
      const { rows } = await pg.query<{ key: string; type: string }>(
        `SELECT attrelid::text || '.' || attnum AS key, atttypid::text AS type
         FROM pg_catalog.pg_attribute WHERE attrelid = ANY($1::oid[]) AND NOT attisdropped`,
        [[...new Set([...this.columns.keys()].map((key) => Number(key.split('.')[0])))]],
      )
      const types = new Map(rows.map((row) => [row.key, row.type]))
      for (const [key, column] of this.columns)
        if (types.get(key) !== column.type) this.columns.delete(key)
    }
  }

  /**
   * The notes of a stub, once its extension is created. The server ran the script, so its functions
   * are told apart by the order of those of one name.
   */
  private async install(pg: PGlite, stub: ExtensionStubSource & { readonly text: Buffer }) {
    if (this.installed.has(stub.name) || !stub.text.includes('@')) return
    const { rows: members } = await pg.query<{ kind: string; oid: number; name: string }>(
      `SELECT CASE d.classid WHEN 'pg_catalog.pg_proc'::pg_catalog.regclass THEN 'function' ELSE 'relation' END AS kind,
              d.objid AS oid, coalesce(p.proname, c.relname)::text AS name
       FROM pg_catalog.pg_extension e
       JOIN pg_catalog.pg_depend d ON d.refobjid = e.oid AND d.deptype = 'e'
         AND d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass
       LEFT JOIN pg_catalog.pg_proc p ON p.oid = d.objid AND d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass
       LEFT JOIN pg_catalog.pg_class c ON c.oid = d.objid AND d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
       WHERE e.extname = $1 AND coalesce(p.proname, c.relname) IS NOT NULL
       ORDER BY d.objid`,
      [stub.name],
    )
    const { rows: created } = await pg.query(
      'SELECT 1 FROM pg_catalog.pg_extension WHERE extname = $1',
      [stub.name],
    )
    if (!created.length) return
    this.installed.add(stub.name)
    const statements = await stubStatements(stub.text)
    const file = { stub }
    const notes = await this.read(stub.text, statements, file)
    const functions = statements.map(({ stmt }) => createdFunction(stmt)?.name ?? null)
    for (const [index, { above, beside }] of notes) {
      const { stmt } = statements[index]!
      const placed = above.map((note) => ({ note, file }))
      const name = functions[index]
      if (name) {
        const own = members.filter((member) => member.kind === 'function' && member.name === name)
        if (own.length !== functions.filter((item) => item === name).length)
          this.report(
            file,
            above[0]!.range,
            `@${above[0]!.word}: which of the functions named "${name}" it is of cannot be told, for the stub does not create each of them once`,
          )
        else {
          const place = functions.slice(0, index).filter((item) => item === name).length
          await this.noteFunction(pg, own[place]!.oid, placed)
        }
      }
      const relation = createdView(stmt) ?? definedTable(stmt)
      const oid = members.find(
        (item) => item.kind === 'relation' && item.name === relation?.name,
      )?.oid
      if (oid === undefined) continue
      if (createdView(stmt)) await this.noteView(pg, oid, placed)
      else await this.noteColumns(pg, { oid }, beside, file)
    }
  }

  /** Whether the check of a function's body is silenced. */
  unchecked(oid: number): boolean {
    const sets = this.functions.get(oid)?.sets ?? []
    return sets.some(({ notes }) => notes.some(({ note }) => note.word === 'unchecked'))
  }

  /** What the notes of the objects that are left say. In a transaction that is the caller's to end. */
  async settle(pg: PGlite): Promise<SettledNotes> {
    await pg.query(`SELECT pg_catalog.set_config('search_path', '', true)`)
    const functions = new Map<number, readonly string[]>()
    const relations = new Map<number, readonly string[]>()
    const modes = new Map<number, 'conservative' | 'definition'>()
    const domains = new Map<number, readonly number[]>()
    const columns = new Map<string, { arrayDimensions?: readonly number[]; jsonSchema?: string }>()
    const json: JsonNote[] = []
    const claims: PlacedClaim[] = []
    const attempt = async <T>(placed: PlacedNote, of: string, read: () => Promise<T>) => {
      try {
        return await read()
      } catch (error) {
        if (!(error instanceof ClaimError)) throw error
        const { note, file } = placed
        const range = error.at ? note.place(error.at.start, error.at.end) : note.range
        this.report(file, range, `@${note.word} of ${of}: ${error.message}`, 'error', error.code)
        return null
      }
    }
    for (const [kind, all, into] of [
      ['function', this.functions, functions],
      ['view', this.views, relations],
    ] as const)
      for (const [oid, noted] of all) {
        const conditions: (PlacedNote & Omit<NoteSet, 'notes'>)[] = []
        for (const { notes, names, searchPath } of noted.sets)
          for (const placed of notes) {
            const { word } = placed.note
            if (word === 'check' || word === 'notnull')
              conditions.push({ ...placed, names, searchPath })
            else if (word === 'conservative' || word === 'definition') modes.set(oid, word)
          }
        if (!conditions.length) continue
        const shape = await resultShape(pg, kind, oid)
        const said: string[] = []
        for (const placed of conditions) {
          const { note, names, searchPath } = placed
          const read = await attempt(placed, shape.label, () =>
            claimOf(pg, shape, note, names, searchPath),
          )
          for (const claim of read ?? []) {
            said.push(claim)
            const written = `@${note.word}${note.text ? ` ${note.text}` : ''}`
            claims.push({ of: shape.key, claim, written, at: placeOfNote(placed) })
          }
        }
        if (said.length) into.set(oid, said)
      }
    // The numbers of dimensions that several notes leave, and an error for one that leaves none.
    const dimensionsOf = async (
      notes: readonly NoteUnder[],
      of: string,
      read: (note: NoteUnder) => Promise<readonly number[]>,
    ) => {
      let left: { dimensions: readonly number[]; at: NoteUnder } | undefined
      for (const placed of notes.filter(({ note }) => note.word === 'check')) {
        const own = await attempt(placed, of, async () => {
          const dimensions = await read(placed)
          const both = left ? left.dimensions.filter((n) => dimensions.includes(n)) : dimensions
          if (!both.length)
            throw new ClaimError(
              `the note at ${this.places.get(left!.at.note)} refuses such arrays`,
            )
          return both
        })
        if (own) left = { dimensions: own, at: placed }
      }
      return left?.dimensions
    }
    // A domain is made after those beneath it.
    for (const [oid, notes] of [...this.domains].sort(([a], [b]) => a - b)) {
      const { rows } = await pg.query<{ label: string }>(
        'SELECT pg_catalog.format_type($1::oid, NULL) AS label',
        [oid],
      )
      const dimensions = await dimensionsOf(notes, `domain ${rows[0]!.label}`, (placed) =>
        domainDimensions(pg, oid, placed.note, placed.searchPath, domains),
      )
      if (dimensions) domains.set(oid, dimensions)
    }
    for (const [key, column] of this.columns) {
      const [relation, position] = key.split('.').map(Number) as [number, number]
      const said: { arrayDimensions?: readonly number[]; jsonSchema?: string } = {}
      const shape = await columnShape(pg, relation, position)
      const dimensions = await dimensionsOf(column.notes, `column ${shape.label}`, (placed) =>
        columnDimensions(
          pg,
          { ...shape, written: placed.name },
          placed.note,
          placed.searchPath,
          domains,
        ),
      )
      if (dimensions && shape.array) said.arrayDimensions = dimensions
      for (const placed of column.notes) {
        const { note } = placed
        if (note.word === 'json') {
          await attempt(placed, `column ${shape.label}`, async () => {
            if (note.text === '') throw new ClaimError('it names no JSON Schema')
            if (!shape.json)
              throw new ClaimError(`the column is of type ${shape.type}, and not json or jsonb`)
            said.jsonSchema = note.text
            json.push({ name: note.text, column: shape.label, at: placeOfNote(placed) })
          })
        }
      }
      columns.set(key, said)
    }
    return {
      diagnostics: this.diagnostics,
      facts: { functions, relations, modes, domains, columns },
      json,
      claims,
    }
  }

  /** Adds what was found of the notes elsewhere. */
  add(diagnostic: SqlDiagnostic): void {
    this.diagnostics.push(diagnostic)
  }

  private report(
    file: NotedFile,
    range: { start: number; end: number },
    message: string,
    severity: 'error' | 'warning' = 'error',
    code = 'note',
  ) {
    this.diagnostics.push({
      ...file,
      message,
      code,
      severity,
      hint: undefined,
      detail: undefined,
      range,
      original: internal(message),
    })
  }
}

const placeOfNote = ({ note, file }: PlacedNote) => ({ ...file, range: note.range })

const searchPathOf = async (pg: PGlite): Promise<string> =>
  (await pg.query<{ path: string }>(`SELECT pg_catalog.current_setting('search_path') AS path`))
    .rows[0]!.path

const states = async (
  pg: PGlite,
  sql: string,
  parameter: unknown,
): Promise<Map<number, string>> => {
  const { rows } = await pg.query<{ oid: number; state: string }>(sql, [parameter])
  return new Map(rows.map((row) => [row.oid, row.state]))
}

const functionStates = (pg: PGlite, oids: readonly number[]) =>
  states(
    pg,
    `SELECT p.oid, ${FUNCTION_STATE} AS state FROM pg_catalog.pg_proc p WHERE p.oid = ANY($1::oid[])`,
    oids,
  )

const functionsNamed = (pg: PGlite, { schema, name }: { schema?: string; name: string }) =>
  states(
    pg,
    `SELECT p.oid, ${FUNCTION_STATE} AS state FROM pg_catalog.pg_proc p
     JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE p.proname = $1 AND n.nspname = ${schema === undefined ? 'pg_catalog.current_schema()' : quoteLiteral(schema)}`,
    name,
  )

const viewStates = (pg: PGlite, oids: readonly number[]) =>
  states(
    pg,
    `SELECT r.ev_class AS oid, pg_catalog.md5(r.ev_action::text) AS state
     FROM pg_catalog.pg_rewrite r WHERE r.ev_class = ANY($1::oid[]) AND r.rulename = '_RETURN'`,
    oids,
  )

/** The function or aggregate a statement creates, or null. */
function createdFunction(stmt: Node): { schema?: string; name: string } | null {
  const names =
    'CreateFunctionStmt' in stmt
      ? stmt.CreateFunctionStmt.funcname
      : 'DefineStmt' in stmt && stmt.DefineStmt.kind === 'OBJECT_AGGREGATE'
        ? stmt.DefineStmt.defnames
        : undefined
  const parts = names?.map((part) => ('String' in part ? (part.String.sval ?? '') : '')) ?? []
  const name = parts.at(-1)
  const schema = parts.at(-2)
  return name === undefined ? null : { ...(schema === undefined ? {} : { schema }), name }
}

/** A relation by its OID, or as a statement names it: one it creates, or one that is there. */
type TableName =
  | { readonly oid: number; readonly name?: undefined }
  | {
      readonly name: string
      readonly schema: string | null
      readonly there: boolean
      readonly temporary: boolean
    }

const relationName = (
  relation: { schemaname?: string; relname?: string; relpersistence?: string } | undefined,
  there: boolean,
): TableName | null =>
  relation?.relname === undefined
    ? null
    : {
        name: relation.relname,
        schema: relation.schemaname === 'pg_temp' ? null : (relation.schemaname ?? null),
        there,
        temporary: relation.relpersistence === 't' || relation.schemaname === 'pg_temp',
      }

function createdView(stmt: Node): TableName | null {
  if ('ViewStmt' in stmt) return relationName(stmt.ViewStmt.view, false)
  return 'CreateTableAsStmt' in stmt && stmt.CreateTableAsStmt.objtype === 'OBJECT_MATVIEW'
    ? relationName(stmt.CreateTableAsStmt.into?.rel, false)
    : null
}

function definedTable(stmt: Node): TableName | null {
  if ('CreateStmt' in stmt) return relationName(stmt.CreateStmt.relation, false)
  if ('CreateForeignTableStmt' in stmt)
    return relationName(stmt.CreateForeignTableStmt.base?.relation, false)
  return 'AlterTableStmt' in stmt ? relationName(stmt.AlterTableStmt.relation, true) : null
}

function createdDomain(stmt: Node): { schema: string | null; name: string } | null {
  if (!('CreateDomainStmt' in stmt)) return null
  const names = stmt.CreateDomainStmt.domainname ?? []
  const [name, schema] = names.map((part) => ('String' in part ? part.String.sval : '')).reverse()
  return name ? { schema: schema ?? null, name } : null
}

const domainOid = async (
  pg: PGlite,
  { schema, name }: { schema: string | null; name: string },
): Promise<number | null> => {
  const { rows } = await pg.query<{ oid: number }>(
    `SELECT t.oid FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
     WHERE t.typname = $1 AND n.nspname = coalesce($2::text, pg_catalog.current_schema())`,
    [name, schema],
  )
  return rows[0]?.oid ?? null
}

async function relationOid(pg: PGlite, relation: TableName): Promise<number | null> {
  if (relation.name === undefined) return relation.oid
  const { name, schema, there, temporary } = relation
  const { rows } = await pg.query<{ oid: number | null }>(
    there && schema === null
      ? 'SELECT pg_catalog.to_regclass($1)::oid AS oid'
      : `SELECT c.oid FROM pg_catalog.pg_class c WHERE c.relname = $1 AND c.relnamespace = ${
          temporary
            ? 'pg_catalog.pg_my_temp_schema()'
            : schema === null
              ? '(SELECT n.oid FROM pg_catalog.pg_namespace n WHERE n.nspname = pg_catalog.current_schema())'
              : `(SELECT n.oid FROM pg_catalog.pg_namespace n WHERE n.nspname = ${quoteLiteral(schema)})`
        }`,
    [there && schema === null ? quoteIdentifier(name) : name],
  )
  return rows[0]?.oid ?? null
}

const stubStatements = async (text: Buffer): Promise<readonly FileStatement[]> =>
  getStatements(await parseSql(text.toString('utf8')), text)

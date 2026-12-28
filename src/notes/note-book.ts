import type { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import type { ExtensionStubSource, SqlDiagnostic } from '../errors.js'
import type { NotedFacts } from '../catalog/types.js'
import { getStatements, parseSql } from '../ast.js'
import { quoteIdentifier, quoteLiteral } from '../extensions/stub-file.js'
import { ClaimError, claimOf, columnDimensions, columnShape, resultShape } from './claims.js'
import { readNotes, type FileStatement, type Note, type StatementNotes } from './read-notes.js'

/** The file a note stands in: a file applied as a migration is, or the stub of an extension. */
export type NotedFile = { readonly migrationIndex: number } | { readonly stub: ExtensionStubSource }

interface PlacedNote {
  readonly note: Note
  readonly file: NotedFile
}

/** The notes of a function or a view, with what its conditions are read under. */
interface Noted {
  readonly notes: readonly PlacedNote[]
  /** The names the result's columns had where the notes were written, by their position. */
  readonly names: ReadonlyMap<number, string>
  readonly searchPath: string
  state: string
}

interface NotedColumn {
  readonly notes: readonly PlacedNote[]
  /** The name the column had where the notes were written. */
  readonly name: string
  readonly searchPath: string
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
  private readonly installed = new Set<string>()
  /** The functions of the name a statement creates, before it. */
  private before: ReadonlyMap<number, string> = new Map()

  constructor(
    private readonly stubs: readonly (ExtensionStubSource & { readonly text: Buffer })[],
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
  }

  private async noteFunction(pg: PGlite, oid: number, notes: readonly PlacedNote[]) {
    const shape = await resultShape(pg, 'function', oid)
    this.functions.set(oid, {
      notes,
      names: new Map(shape.columns.map((column) => [column.position, column.name])),
      searchPath: await searchPathOf(pg),
      state: (await functionStates(pg, [oid])).get(oid) ?? '',
    })
  }

  private async noteView(pg: PGlite, oid: number, notes: readonly PlacedNote[]) {
    const shape = await resultShape(pg, 'view', oid)
    this.views.set(oid, {
      notes,
      names: new Map(shape.columns.map((column) => [column.position, column.name])),
      searchPath: await searchPathOf(pg),
      state: (await viewStates(pg, [oid])).get(oid) ?? '',
    })
  }

  private async noteColumns(
    pg: PGlite,
    table: TableName,
    beside: StatementNotes['beside'],
    file: NotedFile,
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
        .map(({ note }) => ({ note, file }))
      // A later note takes the place of an earlier one of its word.
      const kept = (this.columns.get(key)?.notes ?? []).filter(
        (item) => !notes.some(({ note }) => note.word === item.note.word),
      )
      this.columns.set(key, { notes: [...kept, ...notes], name, searchPath, type: column.type })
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
    return this.functions.get(oid)?.notes.some(({ note }) => note.word === 'unchecked') ?? false
  }

  /** What the notes of the objects that are left say. In a transaction that is the caller's to end. */
  async settle(pg: PGlite): Promise<SettledNotes> {
    await pg.query(`SELECT pg_catalog.set_config('search_path', '', true)`)
    const functions = new Map<number, readonly string[]>()
    const relations = new Map<number, readonly string[]>()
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
        const conditions = noted.notes.filter(({ note }) =>
          ['check', 'notnull'].includes(note.word),
        )
        if (!conditions.length) continue
        const shape = await resultShape(pg, kind, oid)
        const said: string[] = []
        for (const placed of conditions) {
          const { note } = placed
          const read = await attempt(placed, shape.label, () =>
            claimOf(pg, shape, note, noted.names, noted.searchPath),
          )
          for (const claim of read ?? []) {
            said.push(claim)
            const written = `@${note.word}${note.text ? ` ${note.text}` : ''}`
            claims.push({ of: shape.key, claim, written, at: placeOfNote(placed) })
          }
        }
        if (said.length) into.set(oid, said)
      }
    for (const [key, column] of this.columns) {
      const [relation, position] = key.split('.').map(Number) as [number, number]
      const said: { arrayDimensions?: readonly number[]; jsonSchema?: string } = {}
      const shape = await columnShape(pg, relation, position)
      for (const placed of column.notes) {
        const { note } = placed
        if (note.word === 'check') {
          const dimensions = await attempt(placed, `column ${shape.label}`, () =>
            columnDimensions(pg, { ...shape, written: column.name }, note, column.searchPath),
          )
          if (dimensions) said.arrayDimensions = dimensions
        } else if (note.word === 'json') {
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
    return { diagnostics: this.diagnostics, facts: { functions, relations, columns }, json, claims }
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

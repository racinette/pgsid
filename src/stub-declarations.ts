import type { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import { mapStrippedToOriginal, type MigrationFile } from './ast.js'
import type { SqlDiagnostic } from './errors.js'

interface Statement {
  readonly migration: MigrationFile
  readonly stmt: Node
  readonly stmtStart: number
  readonly stmtEnd: number
}

type Catalog = 'pg_class' | 'pg_type' | 'pg_proc' | 'pg_namespace'

/** An object as a statement names it. */
interface Named {
  readonly catalog: Catalog
  readonly what: string
  readonly schema: string | null
  readonly name: string
  readonly temporary: boolean
  /** Whether the statement makes the object, or changes one that is there. */
  readonly creates: boolean
}

const text = (node: Node | undefined): string | undefined =>
  node && 'String' in node ? node.String.sval : undefined

type Relation = { schemaname?: string; relname?: string; relpersistence?: string } | undefined

const relation = (what: string, from: Relation, creates = true): Named => ({
  catalog: 'pg_class',
  what,
  schema: from?.schemaname === 'pg_temp' ? null : (from?.schemaname ?? null),
  name: from?.relname ?? '',
  temporary: from?.relpersistence === 't' || from?.schemaname === 'pg_temp',
  creates,
})

const listed = (catalog: Catalog, what: string, names: readonly Node[] | undefined): Named => ({
  catalog,
  what,
  schema: text(names?.at(-2)) ?? null,
  name: text(names?.at(-1)) ?? '',
  temporary: false,
  creates: true,
})

/** What a declaring statement declares, null for one with a name of its own kind, or undefined for another statement. */
function declared(stmt: Node): Named | null | undefined {
  if ('CreateStmt' in stmt) return relation('table', stmt.CreateStmt.relation)
  if ('CreateForeignTableStmt' in stmt)
    return relation('table', stmt.CreateForeignTableStmt.base?.relation)
  if ('ViewStmt' in stmt) return relation('view', stmt.ViewStmt.view)
  if ('CreateTableAsStmt' in stmt)
    return relation(
      stmt.CreateTableAsStmt.objtype === 'OBJECT_MATVIEW' ? 'materialized view' : 'table',
      stmt.CreateTableAsStmt.into?.rel,
    )
  if ('CreateSeqStmt' in stmt) return relation('sequence', stmt.CreateSeqStmt.sequence)
  if ('IndexStmt' in stmt) return relation('table', stmt.IndexStmt.relation, false)
  if ('AlterTableStmt' in stmt) return relation('table', stmt.AlterTableStmt.relation, false)
  if ('CompositeTypeStmt' in stmt)
    return { ...relation('type', stmt.CompositeTypeStmt.typevar), catalog: 'pg_type' }
  if ('CreateEnumStmt' in stmt) return listed('pg_type', 'type', stmt.CreateEnumStmt.typeName)
  if ('CreateRangeStmt' in stmt) return listed('pg_type', 'type', stmt.CreateRangeStmt.typeName)
  if ('CreateDomainStmt' in stmt)
    return listed('pg_type', 'domain', stmt.CreateDomainStmt.domainname)
  if ('CreateFunctionStmt' in stmt)
    return listed(
      'pg_proc',
      stmt.CreateFunctionStmt.is_procedure ? 'procedure' : 'function',
      stmt.CreateFunctionStmt.funcname,
    )
  if ('CreateSchemaStmt' in stmt) {
    const { schemaname = '', schemaElts } = stmt.CreateSchemaStmt
    if (schemaElts?.length || !schemaname) return undefined
    return {
      catalog: 'pg_namespace',
      what: 'schema',
      schema: null,
      name: schemaname,
      temporary: false,
      creates: true,
    }
  }
  if ('DefineStmt' in stmt) {
    const { kind, defnames } = stmt.DefineStmt
    if (kind === 'OBJECT_AGGREGATE') return listed('pg_proc', 'aggregate', defnames)
    if (kind === 'OBJECT_TYPE') return listed('pg_type', 'type', defnames)
    return kind === 'OBJECT_OPERATOR' || kind === 'OBJECT_COLLATION' ? null : undefined
  }
  return 'CreateCastStmt' in stmt ? null : undefined
}

const shown = ({ what, schema, name }: Named): string =>
  `${what} "${schema === null ? name : `${schema}.${name}`}"`

const NAMES: Record<Catalog, { name: string; schema: string | null }> = {
  pg_class: { name: 'relname', schema: 'relnamespace' },
  pg_type: { name: 'typname', schema: 'typnamespace' },
  pg_proc: { name: 'proname', schema: 'pronamespace' },
  pg_namespace: { name: 'nspname', schema: null },
}

/**
 * Holds the files that declare what the migrations do not make to that: they declare and do nothing
 * else, and what they declare is not the migrations' too.
 */
export class Declarations {
  /** The objects that were there before the first of these files, by catalog, with their rows' versions. */
  private there: Record<Catalog, Map<number, string>> | undefined
  private first = 0

  constructor(
    private readonly files: ReadonlyMap<number, MigrationFile>,
    private readonly pathOf: (index: number) => string = (index) => `file ${index}`,
  ) {}

  async begin(pg: PGlite): Promise<void> {
    if (this.there) return
    this.first = Math.max(...this.files.keys())
    this.there = await this.objects(pg)
  }

  private async objects(pg: PGlite): Promise<Record<Catalog, Map<number, string>>> {
    const found = {
      pg_class: new Map(),
      pg_type: new Map(),
      pg_proc: new Map(),
      pg_namespace: new Map(),
    }
    const { rows } = await pg.query<{ catalog: Catalog; oid: number; version: string }>(
      Object.keys(NAMES)
        .map(
          (catalog) =>
            `SELECT '${catalog}' AS catalog, oid, ctid::text AS version FROM pg_catalog.${catalog}`,
        )
        .join(' UNION ALL '),
    )
    for (const { catalog, oid, version } of rows) found[catalog].set(oid, version)
    return found
  }

  /** The functions and relations these files made. */
  async made(pg: PGlite): Promise<{ functions: number[]; relations: number[] }> {
    const now = await this.objects(pg)
    const fresh = (catalog: Catalog) =>
      [...now[catalog].keys()].filter((oid) => !this.there![catalog].has(oid))
    return { functions: fresh('pg_proc'), relations: fresh('pg_class') }
  }

  /** Why a statement does not stand in such a file, or null. */
  async refusal(pg: PGlite, statement: Statement): Promise<SqlDiagnostic | null> {
    const named = declared(statement.stmt)
    if (named === null) return null
    if (named === undefined)
      return this.refuse(
        statement,
        'CreateExtensionStmt' in statement.stmt
          ? 'A file of stubs.schema creates no extension: a migration creates it, and an extension that pgsid does not have is declared in stubs.extensions'
          : 'A file of stubs.schema only declares what a database has beside what the migrations make: schemas, types, domains, sequences, tables, views, functions, aggregates and operators',
      )
    // The function a statement replaces is known when it has run.
    if (named.catalog === 'pg_proc') return null
    const oid = await this.find(pg, named)
    if (oid === null || !this.there![named.catalog].has(oid)) return null
    return this.clash(statement, named)
  }

  /** The refusal of a statement that replaced a function of the migrations, or null. */
  async replaced(pg: PGlite, statement: Statement): Promise<SqlDiagnostic | null> {
    const named = declared(statement.stmt)
    if (named?.catalog !== 'pg_proc') return null
    const { rows } = await pg.query<{ oid: number; version: string }>(
      'SELECT oid, ctid::text AS version FROM pg_catalog.pg_proc WHERE proname = $1',
      [named.name],
    )
    const own = rows.some(({ oid, version }) => {
      const before = this.there!.pg_proc.get(oid)
      return before !== undefined && before !== version
    })
    return own ? this.clash(statement, named) : null
  }

  /** The refusal of a statement that PostgreSQL refused for an object that is there, or null. */
  duplicate(statement: Statement, code: string | undefined): SqlDiagnostic | null {
    const named = declared(statement.stmt)
    return named?.catalog === 'pg_proc' && code === '42723' ? this.clash(statement, named) : null
  }

  private async find(pg: PGlite, named: Named): Promise<number | null> {
    const { name, schema } = NAMES[named.catalog]
    // What an unqualified name would mean in a query is what a temporary table hides.
    const anywhere = (named.temporary || !named.creates) && named.schema === null
    if (anywhere) {
      const { rows } = await pg.query<{ oid: number | null }>(
        'SELECT pg_catalog.to_regclass(pg_catalog.quote_ident($1))::oid AS oid',
        [named.name],
      )
      return rows[0]!.oid
    }
    const { rows } = await pg.query<{ oid: number }>(
      `SELECT o.oid FROM pg_catalog.${named.catalog} o WHERE o.${name} = $1${
        schema === null
          ? ' AND $2::text IS NULL'
          : ` AND o.${schema} = (SELECT n.oid FROM pg_catalog.pg_namespace n
               WHERE n.nspname = coalesce($2::text, pg_catalog.current_schema()))`
      }`,
      [named.name, named.schema],
    )
    return rows[0]?.oid ?? null
  }

  private clash(statement: Statement, named: Named): SqlDiagnostic {
    const place = this.placeOf(named, statement)
    const by = place ?? 'by a statement that one of them runs in a block or a function'
    return this.refuse(
      statement,
      named.creates
        ? `${shown(named)} is declared here and is made by the migrations too, ${by}: a file of stubs.schema declares only what they do not make`
        : `${shown(named)} is made by the migrations, ${by}: a file of stubs.schema changes only what such files declare`,
      'stub-of-existing',
    )
  }

  // The last statement of a migration that makes an object of the name.
  private placeOf(named: Named, own: Statement): string | null {
    let found: string | null = null
    for (const [index, file] of this.files) {
      if (index >= this.first || file === own.migration) continue
      for (const { stmt, stmtStart, bytes } of file.statements) {
        const other = declared(stmt)
        if (
          !other?.creates ||
          other.catalog !== named.catalog ||
          other.name !== named.name ||
          (other.schema !== null && named.schema !== null && other.schema !== named.schema)
        )
          continue
        const leading = /^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/u.exec(
          bytes.toString('latin1'),
        )![0]
        const start = mapStrippedToOriginal(file.removals, stmtStart + leading.length)
        const line = file.source.subarray(0, start).toString('latin1').split('\n').length
        found = `at ${this.pathOf(index)}:${line}`
      }
    }
    return found
  }

  private refuse(statement: Statement, message: string, code?: string): SqlDiagnostic {
    const { migration, stmtStart, stmtEnd } = statement
    return {
      migrationIndex: migration.index,
      message,
      code,
      severity: 'error',
      hint: undefined,
      detail: undefined,
      range: {
        start: mapStrippedToOriginal(migration.removals, stmtStart),
        end: mapStrippedToOriginal(migration.removals, stmtEnd),
      },
      original: { source: 'internal', error: new Error(message) },
    }
  }
}

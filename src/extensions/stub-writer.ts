import { quoteLiteral } from './stub-file.js'

/** Runs a query on the database that has the extension. */
export type StubQuery = <Row>(sql: string, parameters?: readonly unknown[]) => Promise<Row[]>

/** The database has no extension of the name. */
export class ExtensionNotInstalledError extends Error {}

// Built-in functions a stub's functions borrow where SQL cannot write one, since it takes no
// argument of a type such as internal: one that gives NULL and one that gives zero, neither of which
// looks at an argument, and one that raises an error.
const givesNull = 'pg_last_wal_receive_lsn'
const givesZero = 'void_in'
const raises = 'internal_in'

const handlers: Readonly<Record<string, string>> = {
  index_am_handler: 'bthandler',
  table_am_handler: 'heap_tableam_handler',
  tsm_handler: 'tsm_system_handler',
}

// What an operator class over each of the server's own access methods must have to make an index, by
// the number the method gives each support function, and which of them borrow another built-in: a
// migration's rows reach the index. The rest only make an index faster.
const supportFunctions: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  btree: { 1: givesZero, 3: givesZero, 4: givesZero },
  hash: { 1: givesZero, 2: givesZero },
  gist: { 1: givesZero, 2: raises, 5: givesZero, 6: raises, 7: givesZero },
  gin: { 1: givesZero, 2: givesZero, 3: givesZero, 4: givesZero, 6: givesZero },
  spgist: { 1: 'spg_text_config', 2: raises, 3: raises, 4: givesZero, 5: givesZero },
  brin: { 1: 'brin_minmax_opcinfo', 2: givesZero, 3: givesZero, 4: givesZero },
}

interface Argument {
  readonly type: string
  readonly kind: string
  readonly mode: string
}
interface RoutineRow {
  readonly oid: number
  readonly name: string
  readonly kind: 'f' | 'p' | 'a' | 'w'
  readonly arguments: string
  readonly signature: string
  readonly result: string | null
  readonly result_type: string
  readonly result_kind: string
  readonly returns_set: boolean
  readonly items: readonly Argument[]
  /** Whether it fits a value of its type to a modifier, as a value stored in a column passes through. */
  readonly fits: boolean
  readonly volatility: 'i' | 's' | 'v'
  readonly strict: boolean
  readonly cost: number
  readonly support: string | null
  readonly supports: readonly { readonly method: string; readonly number: number }[]
}

interface Member {
  readonly class: string
  readonly oid: number
  readonly description: string
}

const key = (kind: string, oid: number): string => `${kind}:${oid}`

/**
 * Writes the stub of an extension from the catalogs of a database that has it: its symbols in an order
 * that applies, none of which does what the extension's does. It only reads.
 */
export async function writeExtensionStub(query: StubQuery, name: string): Promise<string> {
  const writer = new StubWriter(query, name)
  return writer.write()
}

class StubWriter {
  readonly #query: StubQuery
  readonly #name: string
  #oid = 0
  readonly #parts: string[] = []
  readonly #last: string[] = []
  readonly #omitted: string[] = []
  readonly #emitters = new Map<string, () => Promise<void> | void>()
  readonly #dependencies = new Map<string, string[]>()
  readonly #state = new Set<string>()
  // The type whose input or output a function is, which has to be there in outline first.
  readonly #typeOf = new Map<string, string>()
  // The built-in each input and output function of a type borrows.
  readonly #borrowed = new Map<number, string>()

  constructor(query: StubQuery, name: string) {
    this.#query = query
    this.#name = name
  }

  async write(): Promise<string> {
    const [extension] = await this.#query<{
      oid: number
      version: string
      schema: string
      fixed: string | null
      requires: string[]
      server: string
      prefixed: boolean
    }>(
      `SELECT e.oid::int8::float8 AS oid, e.extversion AS version, n.nspname AS schema,
         (SELECT v.schema::text FROM pg_catalog.pg_available_extension_versions v
          WHERE v.name = e.extname AND v.version = e.extversion) AS fixed,
         ARRAY(SELECT r.extname::text FROM pg_catalog.pg_depend d
           JOIN pg_catalog.pg_extension r ON r.oid = d.refobjid
           WHERE d.classid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND d.objid = e.oid
             AND d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass ORDER BY 1) AS requires,
         pg_catalog.current_setting('server_version') AS server,
         EXISTS (SELECT 1 FROM pg_catalog.pg_settings s
           WHERE pg_catalog.starts_with(s.name, e.extname || '.')) AS prefixed
       FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
       WHERE e.extname = $1`,
      [this.#name],
    )
    if (!extension)
      throw new ExtensionNotInstalledError(
        `The database has no extension ${JSON.stringify(this.#name)}; run CREATE EXTENSION in it first`,
      )
    this.#oid = extension.oid
    // Names print bare where CREATE EXTENSION will find them: in the extension's schema and in those
    // of the extensions it requires.
    await this.#query(
      `SELECT pg_catalog.set_config('search_path', pg_catalog.concat_ws(', ', pg_catalog.quote_ident($1),
         (SELECT pg_catalog.string_agg(DISTINCT pg_catalog.quote_ident(n.nspname), ', ')
          FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
          WHERE e.extname = ANY($2::text[]) AND n.nspname <> $1)), true)`,
      [extension.schema, extension.requires],
    )
    const members = await this.#members()
    await this.#read(members, extension.schema)
    await this.#readDependencies()
    const order = [
      'pg_namespace', 'pg_type', 'pg_proc', 'pg_operator', 'pg_cast', 'pg_am', 'pg_opfamily',
      'pg_opclass', 'pg_language', 'pg_foreign_data_wrapper', 'pg_ts_parser', 'pg_ts_template',
      'pg_ts_dict', 'pg_ts_config', 'pg_class',
    ] // prettier-ignore
    const known = members
      .filter((member) => this.#emitters.has(key(member.class, member.oid)))
      .sort((a, b) => order.indexOf(a.class) - order.indexOf(b.class) || a.oid - b.oid)
    for (const member of known) await this.#emit(key(member.class, member.oid))
    return `${[
      this.#head(extension),
      ...this.#parts,
      ...this.#last,
      ...(this.#omitted.length === 0
        ? []
        : [
            `-- Left out, since a stub written so has none of its kind:\n${this.#omitted
              .map((item) => `--   ${item}`)
              .join('\n')}`,
          ]),
    ].join('\n\n')}\n`
  }

  #head(extension: {
    version: string
    server: string
    fixed: string | null
    requires: string[]
    prefixed: boolean
  }): string {
    const settings = [
      `SET LOCAL pgsid.extension_version = ${quoteLiteral(extension.version)};`,
      ...(extension.fixed === null
        ? []
        : [`SET LOCAL pgsid.extension_schema = ${quoteLiteral(extension.fixed)};`]),
      ...extension.requires.map(
        (name) => `CREATE EXTENSION IF NOT EXISTS ${JSON.stringify(name)};`,
      ),
    ]
    const prefixes = extension.prefixed
      ? `-- The prefixes of the storage options the extension adds, as in WITH (${this.#name}.x = 1). The database
-- tells only that of its settings; name any other the extension takes, with a comma between them.
SET LOCAL pgsid.option_prefixes = ${quoteLiteral(this.#name)};`
      : `-- If the extension adds storage options with a prefix, as in WITH (prefix.x = 1), name it here. The
-- database does not tell.
-- SET LOCAL pgsid.option_prefixes = 'prefix';`
    return `-- A stub of extension ${this.#name} ${extension.version}: its symbols, read from PostgreSQL ${extension.server} by
-- pgsid stub ${this.#name}. pgsid runs it where a migration creates the extension.
--
-- Its functions do nothing. One that changes the schema, as TimescaleDB's create_hypertable sets the
-- time column NOT NULL, does so for pgsid once its body here does:
--   LANGUAGE plpgsql AS $$ BEGIN
--     EXECUTE format('ALTER TABLE %s ALTER COLUMN %I SET NOT NULL', relation, time_column_name);
--   END $$;

${settings.join('\n')}

${prefixes}`
  }

  async #members(): Promise<Member[]> {
    const rows = await this.#query<Member>(
      `SELECT c.relname AS class, d.objid::int8::float8 AS oid,
         pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS description
       FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_class c ON c.oid = d.classid
       WHERE d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND d.refobjid = $1
         AND d.deptype = 'e' ORDER BY 1, 2`,
      [this.#oid],
    )
    return rows
  }

  async #read(members: readonly Member[], schema: string): Promise<void> {
    const of = (kind: string): number[] =>
      members.filter((member) => member.class === kind).map((member) => member.oid)
    await this.#readSchemas(of('pg_namespace'), schema)
    await this.#readTypes(of('pg_type'))
    await this.#readRoutines(of('pg_proc'))
    await this.#readOperators(of('pg_operator'))
    await this.#readCasts(of('pg_cast'))
    await this.#readMethods(of('pg_am'))
    await this.#readOperatorClasses(of('pg_opfamily'), of('pg_opclass'), of('pg_operator'))
    await this.#readRelations(of('pg_class'))
    await this.#readLanguages(of('pg_language'), of('pg_foreign_data_wrapper'))
    await this.#readTextSearch(members)
    // A row type and an array's come with what they are of.
    const implied = new Set(
      (
        await this.#query<{ oid: number }>(
          `SELECT t.oid::int8::float8 AS oid FROM pg_catalog.pg_type t
           LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
           WHERE t.oid = ANY($1::oid[]) AND (c.relkind <> 'c' OR t.typtype = 'm'
             OR EXISTS (SELECT 1 FROM pg_catalog.pg_type item WHERE item.typarray = t.oid))`,
          [of('pg_type')],
        )
      ).map((row) => row.oid),
    )
    for (const member of members)
      if (
        !this.#emitters.has(key(member.class, member.oid)) &&
        !(member.class === 'pg_type' && implied.has(member.oid))
      )
        this.#omitted.push(member.description)
  }

  // Emits what an object needs, then the object. What needs itself, through others, is emitted once.
  async #emit(id: string): Promise<void> {
    if (this.#state.has(id)) return
    const type = this.#typeOf.get(id)
    if (type !== undefined && !this.#state.has(type)) return this.#emit(type)
    this.#state.add(id)
    if (this.#outlines.has(id)) this.#parts.push(this.#outlines.get(id)!)
    for (const needed of this.#dependencies.get(id) ?? [])
      if (this.#emitters.has(needed)) await this.#emit(needed)
    await this.#emitters.get(id)?.()
  }
  readonly #outlines = new Map<string, string>()

  async #readDependencies(): Promise<void> {
    const rows = await this.#query<{ item: string; needed: string }>(
      `WITH members AS (
         SELECT d.classid, d.objid FROM pg_catalog.pg_depend d
         WHERE d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND d.refobjid = $1
           AND d.deptype = 'e'
       ), direct AS (
         SELECT classid, objid, classid AS owner_class, objid AS owner FROM members
         UNION SELECT 'pg_catalog.pg_type'::pg_catalog.regclass, t.oid, m.classid, m.objid
         FROM pg_catalog.pg_type t JOIN members m
           ON m.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND t.typrelid = m.objid
       ), owned AS (
         SELECT * FROM direct
         UNION SELECT d.classid, t.typarray, d.owner_class, d.owner
         FROM direct d JOIN pg_catalog.pg_type t ON t.oid = d.objid AND t.typarray <> 0
         WHERE d.classid = 'pg_catalog.pg_type'::pg_catalog.regclass
         UNION SELECT d.classid, d.objid, o.classid, o.objid
         FROM pg_catalog.pg_depend d JOIN members o ON o.classid = d.refclassid AND o.objid = d.refobjid
         WHERE d.classid IN ('pg_catalog.pg_attrdef'::pg_catalog.regclass, 'pg_catalog.pg_constraint'::pg_catalog.regclass,
             'pg_catalog.pg_amop'::pg_catalog.regclass, 'pg_catalog.pg_amproc'::pg_catalog.regclass)
           AND d.deptype IN ('a', 'i')
           AND d.refclassid IN ('pg_catalog.pg_class'::pg_catalog.regclass, 'pg_catalog.pg_type'::pg_catalog.regclass,
             'pg_catalog.pg_opclass'::pg_catalog.regclass)
       )
       SELECT DISTINCT i.owner_class::pg_catalog.regclass::text || ':' || i.owner AS item,
         n.owner_class::pg_catalog.regclass::text || ':' || n.owner AS needed
       FROM pg_catalog.pg_depend d
       JOIN owned i ON i.classid = d.classid AND i.objid = d.objid
       JOIN owned n ON n.classid = d.refclassid AND n.objid = d.refobjid
       WHERE (i.owner_class, i.owner) <> (n.owner_class, n.owner)
         -- A column owns its sequence once both are there, and its default needs the sequence.
         AND NOT (d.deptype = 'a' AND d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
           AND d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass)
       ORDER BY 1, 2`,
      [this.#oid],
    )
    for (const { item, needed } of rows)
      this.#dependencies.set(item, [...(this.#dependencies.get(item) ?? []), needed])
  }

  async #readSchemas(oids: readonly number[], own: string): Promise<void> {
    const rows = await this.#query<{ oid: number; name: string; own: boolean }>(
      `SELECT oid::int8::float8 AS oid, pg_catalog.quote_ident(nspname) AS name, nspname = $2 AS own
       FROM pg_catalog.pg_namespace WHERE oid = ANY($1::oid[])`,
      [oids, own],
    )
    for (const row of rows)
      this.#emitters.set(key('pg_namespace', row.oid), () => {
        if (!row.own) this.#parts.push(`CREATE SCHEMA ${row.name};`)
      })
  }

  // -------------------------------------------------------------------------
  // Types
  // -------------------------------------------------------------------------

  async #readTypes(oids: readonly number[]): Promise<void> {
    const rows = await this.#query<{
      oid: number
      name: string
      kind: string
      defined: boolean
      relation_kind: string | null
      input: number
      output: number
      receive: number
      send: number
      modifier_in: number
      modifier_out: number
      functions: Record<string, string>
      category: string
      preferred: boolean
      delimiter: string
      default: string | null
      collatable: boolean
      element: string | null
      subscripted: boolean
      subscript: string | null
      is_array: boolean
      labels: string[]
      base: string | null
      collation: string | null
      not_null: boolean
      constraints: string[]
      fields: string[]
      subtype: string | null
      canonical: number
      subtype_class: string | null
      multirange: string | null
    }>(
      `SELECT t.oid::int8::float8 AS oid, pg_catalog.format_type(t.oid, NULL) AS name, t.typtype AS kind,
         t.typisdefined AS defined, c.relkind AS relation_kind,
         t.typinput::oid::int8::float8 AS input, t.typoutput::oid::int8::float8 AS output,
         t.typreceive::oid::int8::float8 AS receive, t.typsend::oid::int8::float8 AS send,
         t.typmodin::oid::int8::float8 AS modifier_in, t.typmodout::oid::int8::float8 AS modifier_out,
         pg_catalog.jsonb_build_object('INPUT', t.typinput::text, 'OUTPUT', t.typoutput::text,
           'RECEIVE', t.typreceive::text, 'SEND', t.typsend::text, 'TYPMOD_IN', t.typmodin::text,
           'TYPMOD_OUT', t.typmodout::text, 'CANONICAL', r.rngcanonical::text) AS functions,
         t.typcategory AS category, t.typispreferred AS preferred, t.typdelim AS delimiter,
         t.typdefault AS default, t.typcollation <> 0 AS collatable,
         CASE WHEN t.typelem <> 0 THEN pg_catalog.format_type(t.typelem, NULL) END AS element,
         s.oid IS NOT NULL AS subscripted, CASE WHEN sn.nspname = 'pg_catalog' THEN s.proname END AS subscript,
         EXISTS (SELECT 1 FROM pg_catalog.pg_type item WHERE item.typarray = t.oid) AS is_array,
         ARRAY(SELECT pg_catalog.quote_literal(e.enumlabel) FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid
           ORDER BY e.enumsortorder) AS labels,
         CASE WHEN t.typtype = 'd' THEN pg_catalog.format_type(t.typbasetype, t.typtypmod) END AS base,
         CASE WHEN t.typcollation <> 0 AND t.typcollation <> b.typcollation
           THEN t.typcollation::pg_catalog.regcollation::text END AS collation,
         t.typnotnull AS not_null,
         ARRAY(SELECT 'CONSTRAINT ' || pg_catalog.quote_ident(k.conname) || ' ' || pg_catalog.pg_get_constraintdef(k.oid, true)
           FROM pg_catalog.pg_constraint k WHERE k.contypid = t.oid AND k.contype = 'c' ORDER BY k.conname) AS constraints,
         ARRAY(SELECT pg_catalog.quote_ident(a.attname) || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod)
           FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
           ORDER BY a.attnum) AS fields,
         CASE WHEN r.rngsubtype IS NOT NULL THEN pg_catalog.format_type(r.rngsubtype, NULL) END AS subtype,
         COALESCE(r.rngcanonical::oid::int8::float8, 0) AS canonical,
         CASE WHEN NOT o.opcdefault THEN pg_catalog.quote_ident(o.opcname) END AS subtype_class,
         CASE WHEN r.rngmultitypid IS NOT NULL THEN pg_catalog.format_type(r.rngmultitypid, NULL) END AS multirange
       FROM pg_catalog.pg_type t
       LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
       LEFT JOIN pg_catalog.pg_type b ON b.oid = t.typbasetype
       LEFT JOIN pg_catalog.pg_range r ON r.rngtypid = t.oid
       LEFT JOIN pg_catalog.pg_opclass o ON o.oid = r.rngsubopc
       LEFT JOIN pg_catalog.pg_proc s ON s.oid = t.typsubscript::oid
       LEFT JOIN pg_catalog.pg_namespace sn ON sn.oid = s.pronamespace
       WHERE t.oid = ANY($1::oid[])`,
      [oids],
    )
    for (const row of rows) {
      const id = key('pg_type', row.oid)
      const outline = (functions: readonly number[]): void => {
        this.#outlines.set(id, `CREATE TYPE ${row.name};`)
        for (const oid of functions) if (oid !== 0) this.#typeOf.set(key('pg_proc', oid), id)
      }
      if (!row.defined)
        this.#emitters.set(id, () => void this.#parts.push(`CREATE TYPE ${row.name};`))
      else if (row.kind === 'e')
        this.#emitters.set(
          id,
          () =>
            void this.#parts.push(`CREATE TYPE ${row.name} AS ENUM (${row.labels.join(', ')});`),
        )
      else if (row.kind === 'd')
        this.#emitters.set(id, () => {
          this.#parts.push(
            `CREATE DOMAIN ${row.name} AS ${[
              row.base,
              ...(row.collation === null ? [] : [`COLLATE ${row.collation}`]),
              ...(row.default === null ? [] : [`DEFAULT ${row.default}`]),
              ...(row.not_null ? ['NOT NULL'] : []),
              ...row.constraints,
            ].join(' ')};`,
          )
        })
      else if (row.kind === 'c' && row.relation_kind === 'c')
        this.#emitters.set(
          id,
          () => void this.#parts.push(`CREATE TYPE ${row.name} AS (${row.fields.join(', ')});`),
        )
      else if (row.kind === 'r') {
        if (row.canonical !== 0) outline([row.canonical])
        this.#emitters.set(id, () => {
          this.#parts.push(
            `CREATE TYPE ${row.name} AS RANGE (${[
              `SUBTYPE = ${row.subtype}`,
              ...(row.subtype_class === null ? [] : [`SUBTYPE_OPCLASS = ${row.subtype_class}`]),
              ...(row.canonical === 0 ? [] : [`CANONICAL = ${row.functions['CANONICAL']}`]),
              ...(row.multirange === null ? [] : [`MULTIRANGE_TYPE_NAME = ${row.multirange}`]),
            ].join(', ')});`,
          )
        })
      } else if (row.kind === 'b' && !row.is_array) {
        outline([row.input, row.output, row.receive, row.send, row.modifier_in, row.modifier_out])
        const like = await this.#storage(row.oid)
        const [modifierIn, modifierOut] =
          row.modifier_in === 0
            ? [givesZero, givesZero]
            : await this.#modifiers(row.oid, row.functions['TYPMOD_IN']!)
        for (const [oid, borrowed] of [
          [row.input, like.input],
          [row.output, like.output],
          [row.receive, like.receive],
          [row.send, like.send],
          [row.modifier_in, modifierIn],
          [row.modifier_out, modifierOut],
        ] as const)
          if (oid !== 0) this.#borrowed.set(oid, borrowed)
        const functions = (
          [
            ['INPUT', row.input],
            ['OUTPUT', row.output],
            ['RECEIVE', row.receive],
            ['SEND', row.send],
            ['TYPMOD_IN', row.modifier_in],
            ['TYPMOD_OUT', row.modifier_out],
          ] as const
        ).flatMap(([part, oid]) => (oid === 0 ? [] : [`${part} = ${row.functions[part]}`]))
        // A subscript handler of the extension's own decides types that no borrowed one would.
        const subscript = !row.subscripted
          ? []
          : row.subscript === null
            ? null
            : [
                ...(row.element === null ? [] : [`ELEMENT = ${row.element}`]),
                `SUBSCRIPT = ${row.subscript}`,
              ]
        if (subscript === null) this.#omitted.push(`subscripts of type ${row.name}`)
        this.#emitters.set(id, () => {
          this.#parts.push(
            `CREATE TYPE ${row.name} (\n  ${[
              ...functions,
              `LIKE = ${like.name}`,
              ...(row.category === 'U' ? [] : [`CATEGORY = ${quoteLiteral(row.category)}`]),
              ...(row.preferred ? ['PREFERRED = true'] : []),
              ...(row.default === null ? [] : [`DEFAULT = ${quoteLiteral(row.default)}`]),
              ...(row.delimiter === ',' ? [] : [`DELIMITER = ${quoteLiteral(row.delimiter)}`]),
              ...(row.collatable ? ['COLLATABLE = true'] : []),
              ...(subscript ?? []),
            ].join(',\n  ')}\n);`,
          )
        })
      }
    }
  }

  // The type of the server's a base type keeps its values as: text, but for one the server reads as a
  // fixed-length type of its own, which a cast without a function needs in the same shape.
  async #storage(oid: number): Promise<{
    name: string
    input: string
    output: string
    receive: string
    send: string
  }> {
    const [shape] = await this.#query<{
      name: string
      input: string
      output: string
      receive: string
      send: string
    }>(
      `SELECT pg_catalog.format_type(b.oid, NULL) AS name, i.proname AS input, o.proname AS output,
         r.proname AS receive, s.proname AS send
       FROM pg_catalog.pg_cast c
       JOIN pg_catalog.pg_type b ON b.oid = CASE WHEN c.castsource = $1 THEN c.casttarget ELSE c.castsource END
       JOIN pg_catalog.pg_proc i ON i.oid = b.typinput::oid JOIN pg_catalog.pg_proc o ON o.oid = b.typoutput::oid
       JOIN pg_catalog.pg_proc r ON r.oid = b.typreceive::oid JOIN pg_catalog.pg_proc s ON s.oid = b.typsend::oid
       WHERE $1 IN (c.castsource, c.casttarget) AND c.castmethod = 'b'
         AND b.typnamespace = 'pg_catalog'::pg_catalog.regnamespace AND b.typlen <> -1
       ORDER BY b.oid LIMIT 1`,
      [oid],
    )
    return (
      shape ?? {
        name: 'text',
        input: 'textin',
        output: 'textout',
        receive: 'textrecv',
        send: 'textsend',
      }
    )
  }

  // The built-ins that read and print a modifier as the type does: those of a length, those of a
  // precision and a scale, or ones that take any modifier and print none.
  async #modifiers(oid: number, modifierIn: string): Promise<[string, string]> {
    for (const [sample, printed, borrowed] of [
      ['{5,2}', '(5,2)', 'numeric'],
      ['{3}', '(3)', 'varchar'],
    ] as const) {
      await this.#query('SAVEPOINT pgsid_stub')
      try {
        const [row] = await this.#query<{ name: string }>(
          `SELECT pg_catalog.format_type($1, ${modifierIn}(${quoteLiteral(sample)}::cstring[])) AS name`,
          [oid],
        )
        if (row!.name.endsWith(printed)) return [`${borrowed}typmodin`, `${borrowed}typmodout`]
      } catch {
        // The type takes no such modifier.
      } finally {
        await this.#query('ROLLBACK TO SAVEPOINT pgsid_stub')
      }
    }
    return [givesZero, 'void_out']
  }

  // -------------------------------------------------------------------------
  // Functions
  // -------------------------------------------------------------------------

  async #readRoutines(oids: readonly number[]): Promise<void> {
    const rows = await this.#query<RoutineRow>(
      `SELECT p.oid::int8::float8 AS oid, ${named('n.nspname', 'p.proname')} AS name, p.prokind AS kind,
         pg_catalog.pg_get_function_arguments(p.oid) AS arguments, p.oid::pg_catalog.regprocedure::text AS signature,
         pg_catalog.pg_get_function_result(p.oid) AS result,
         pg_catalog.format_type(p.prorettype, NULL) AS result_type, r.typtype AS result_kind,
         p.proretset AS returns_set,
         (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('type', pg_catalog.format_type(t.oid, NULL),
             'kind', t.typtype, 'mode', COALESCE(p.proargmodes[u.at], 'i')) ORDER BY u.at), '[]')
          FROM pg_catalog.unnest(COALESCE(p.proallargtypes, p.proargtypes::oid[])) WITH ORDINALITY AS u(type, at)
          JOIN pg_catalog.pg_type t ON t.oid = u.type) AS items,
         EXISTS (SELECT 1 FROM pg_catalog.pg_cast c WHERE c.castfunc = p.oid AND c.castsource = c.casttarget) AS fits,
         p.provolatile AS volatility, p.proisstrict AS strict, p.procost AS cost,
         CASE WHEN p.prosupport::oid <> 0 THEN p.prosupport::text END AS support,
         (SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object('method', a.amname, 'number', x.amprocnum)), '[]')
          FROM pg_catalog.pg_amproc x JOIN pg_catalog.pg_opfamily f ON f.oid = x.amprocfamily
          JOIN pg_catalog.pg_am a ON a.oid = f.opfmethod WHERE x.amproc::oid = p.oid) AS supports
       FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_catalog.pg_type r ON r.oid = p.prorettype
       WHERE p.oid = ANY($1::oid[])`,
      [oids],
    )
    const aggregates = new Map(
      (
        await this.#query<{
          oid: number
          kind: string
          transition: string
          state: string
          final: string | null
          extra: boolean
          initial: string | null
          arguments: string
        }>(
          `SELECT a.aggfnoid::oid::int8::float8 AS oid, a.aggkind AS kind, a.aggtransfn::text AS transition,
             pg_catalog.format_type(a.aggtranstype, NULL) AS state,
             CASE WHEN a.aggfinalfn::oid <> 0 THEN a.aggfinalfn::text END AS final, a.aggfinalextra AS extra,
             a.agginitval AS initial, pg_catalog.pg_get_function_arguments(a.aggfnoid) AS arguments
           FROM pg_catalog.pg_aggregate a WHERE a.aggfnoid::oid = ANY($1::oid[])`,
          [oids],
        )
      ).map((row) => [row.oid, row]),
    )
    for (const row of rows) {
      const aggregate = aggregates.get(row.oid)
      this.#emitters.set(key('pg_proc', row.oid), () => {
        this.#parts.push(
          aggregate
            ? `CREATE AGGREGATE ${row.name}(${aggregate.arguments || '*'}) (${[
                `SFUNC = ${aggregate.transition}`,
                `STYPE = ${aggregate.state}`,
                ...(aggregate.final === null ? [] : [`FINALFUNC = ${aggregate.final}`]),
                ...(aggregate.extra ? ['FINALFUNC_EXTRA'] : []),
                ...(aggregate.initial === null
                  ? []
                  : [`INITCOND = ${quoteLiteral(aggregate.initial)}`]),
                ...(aggregate.kind === 'h' ? ['HYPOTHETICAL'] : []),
              ].join(', ')});`
            : this.#routine(row),
        )
      })
    }
  }

  #routine(row: RoutineRow): string {
    const { language, body } = this.#body(row)
    const quoted = body.includes('\n') ? `$$${body}$$` : quoteLiteral(body)
    const head =
      row.kind === 'p'
        ? `CREATE PROCEDURE ${row.name}(${row.arguments})`
        : `CREATE FUNCTION ${row.name}(${row.arguments}) RETURNS ${row.result}`
    const cost = language === 'internal' ? 1 : 100
    return `${[
      head,
      `LANGUAGE ${language}`,
      ...(row.kind === 'w' ? ['WINDOW'] : []),
      ...(row.kind === 'p' || row.volatility === 'v'
        ? []
        : [row.volatility === 'i' ? 'IMMUTABLE' : 'STABLE']),
      ...(row.strict ? ['STRICT'] : []),
      ...(row.kind === 'p' || row.cost === cost ? [] : [`COST ${row.cost}`]),
      ...(row.support === null ? [] : [`SUPPORT ${row.support}`]),
      `AS ${quoted}`,
    ].join(' ')};`
  }

  #body(row: RoutineRow): { language: string; body: string } {
    const internal = (body: string) => ({ language: 'internal', body })
    const borrowed = this.#borrowed.get(row.oid)
    if (borrowed !== undefined) return internal(borrowed)
    const handler = handlers[row.result_type]
    if (handler !== undefined) return internal(handler)
    if (row.result_type === 'trigger')
      return { language: 'plpgsql', body: 'BEGIN RETURN COALESCE(NEW, OLD); END' }
    if (row.result_type === 'event_trigger') return { language: 'plpgsql', body: 'BEGIN END' }
    const inputs = row.items.filter((item) => 'ibv'.includes(item.mode))
    const support = row.supports
      .map(({ method, number }) => supportFunctions[method]?.[number])
      .find((body) => body !== undefined)
    const beyondSql = (item: { type: string; kind: string }): boolean =>
      item.kind === 'p' && !polymorphic(item.type)
    if (
      row.kind === 'w' ||
      inputs.some(beyondSql) ||
      (beyondSql({ type: row.result_type, kind: row.result_kind }) &&
        !['void', 'record'].includes(row.result_type))
    )
      return internal(
        support ?? (['internal', 'void'].includes(row.result_type) ? givesZero : givesNull),
      )
    const nothing = (type: string): string => {
      if (!polymorphic(type)) return `NULL::${type}`
      const typed = polymorphicValue(type, inputs)
      return typed === null ? 'NULL' : `CASE WHEN false THEN ${typed} END`
    }
    const outputs = row.items.filter((item) => 'obt'.includes(item.mode))
    // An index of a migration's rows calls these, and takes no NULL of them.
    const answer =
      row.supports.length > 0 && ['integer', 'bigint', 'double precision'].includes(row.result_type)
        ? `0::${row.result_type}`
        : outputs.length > 0
          ? outputs.map((item) => nothing(item.type)).join(', ')
          : ['void', 'record', '-'].includes(row.result_type)
            ? 'NULL'
            : row.fits
              ? '$1'
              : nothing(row.result_type)
    return { language: 'sql', body: `SELECT ${answer}${row.returns_set ? ' WHERE false' : ''}` }
  }

  // -------------------------------------------------------------------------
  // Operators, casts, access methods and operator classes
  // -------------------------------------------------------------------------

  async #readOperators(oids: readonly number[]): Promise<void> {
    const rows = await this.#query<{
      oid: number
      name: string
      function: string
      left: string | null
      right: string | null
      commutator: string | null
      negator: string | null
      hashes: boolean
      merges: boolean
    }>(
      `SELECT o.oid::int8::float8 AS oid, ${operatorName('o', 'n')} AS name, o.oprcode::text AS function,
         CASE WHEN o.oprleft <> 0 THEN pg_catalog.format_type(o.oprleft, NULL) END AS left,
         CASE WHEN o.oprright <> 0 THEN pg_catalog.format_type(o.oprright, NULL) END AS right,
         CASE WHEN c.oid = ANY($1::oid[]) THEN ${operatorName('c', 'cn')} END AS commutator,
         CASE WHEN g.oid = ANY($1::oid[]) THEN ${operatorName('g', 'gn')} END AS negator,
         o.oprcanhash AS hashes, o.oprcanmerge AS merges
       FROM pg_catalog.pg_operator o JOIN pg_catalog.pg_namespace n ON n.oid = o.oprnamespace
       LEFT JOIN pg_catalog.pg_operator c ON c.oid = o.oprcom
       LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = c.oprnamespace
       LEFT JOIN pg_catalog.pg_operator g ON g.oid = o.oprnegate
       LEFT JOIN pg_catalog.pg_namespace gn ON gn.oid = g.oprnamespace
       WHERE o.oid = ANY($1::oid[])`,
      [oids],
    )
    for (const row of rows)
      this.#emitters.set(key('pg_operator', row.oid), () => {
        this.#parts.push(
          `CREATE OPERATOR ${row.name} (${[
            `FUNCTION = ${row.function}`,
            ...(row.left === null ? [] : [`LEFTARG = ${row.left}`]),
            ...(row.right === null ? [] : [`RIGHTARG = ${row.right}`]),
            ...(row.commutator === null ? [] : [`COMMUTATOR = OPERATOR(${row.commutator})`]),
            ...(row.negator === null ? [] : [`NEGATOR = OPERATOR(${row.negator})`]),
            ...(row.hashes ? ['HASHES'] : []),
            ...(row.merges ? ['MERGES'] : []),
          ].join(', ')});`,
        )
      })
  }

  async #readCasts(oids: readonly number[]): Promise<void> {
    const rows = await this.#query<{
      oid: number
      source: string
      target: string
      method: string
      function: string
      context: string
      same_shape: boolean
    }>(
      `SELECT c.oid::int8::float8 AS oid, pg_catalog.format_type(c.castsource, NULL) AS source,
         pg_catalog.format_type(c.casttarget, NULL) AS target, c.castmethod AS method,
         c.castfunc::pg_catalog.regprocedure::text AS function, c.castcontext AS context,
         NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type t WHERE t.oid IN (c.castsource, c.casttarget)
           AND t.typnamespace = 'pg_catalog'::pg_catalog.regnamespace AND t.typlen = -1 AND t.typalign <> 'i') AS same_shape
       FROM pg_catalog.pg_cast c WHERE c.oid = ANY($1::oid[])`,
      [oids],
    )
    for (const row of rows)
      this.#emitters.set(key('pg_cast', row.oid), () => {
        const how =
          row.method === 'f'
            ? `WITH FUNCTION ${row.function}`
            : row.method === 'b' && row.same_shape
              ? 'WITHOUT FUNCTION'
              : 'WITH INOUT'
        const when = { a: ' AS ASSIGNMENT', i: ' AS IMPLICIT' }[row.context] ?? ''
        this.#parts.push(`CREATE CAST (${row.source} AS ${row.target}) ${how}${when};`)
      })
  }

  async #readMethods(oids: readonly number[]): Promise<void> {
    const rows = await this.#query<{ oid: number; name: string; type: string; handler: string }>(
      `SELECT oid::int8::float8 AS oid, pg_catalog.quote_ident(amname) AS name, amtype AS type,
         amhandler::text AS handler FROM pg_catalog.pg_am WHERE oid = ANY($1::oid[])`,
      [oids],
    )
    for (const row of rows)
      this.#emitters.set(key('pg_am', row.oid), () => {
        this.#parts.push(
          `CREATE ACCESS METHOD ${row.name} TYPE ${row.type === 'i' ? 'INDEX' : 'TABLE'} HANDLER ${row.handler};`,
        )
      })
  }

  async #readOperatorClasses(
    families: readonly number[],
    classes: readonly number[],
    operators: readonly number[],
  ): Promise<void> {
    const familyRows = await this.#query<{ oid: number; name: string; method: string }>(
      `SELECT f.oid::int8::float8 AS oid, ${named('n.nspname', 'f.opfname')} AS name,
         pg_catalog.quote_ident(a.amname) AS method
       FROM pg_catalog.pg_opfamily f JOIN pg_catalog.pg_namespace n ON n.oid = f.opfnamespace
       JOIN pg_catalog.pg_am a ON a.oid = f.opfmethod WHERE f.oid = ANY($1::oid[])`,
      [families],
    )
    for (const row of familyRows)
      this.#emitters.set(key('pg_opfamily', row.oid), () => {
        this.#parts.push(`CREATE OPERATOR FAMILY ${row.name} USING ${row.method};`)
      })

    // The entries of the families, by the class that holds each; the loose ones by their family.
    const entries = await this.#query<{
      class: number | null
      family: string
      method: string
      kind: 'OPERATOR' | 'FUNCTION'
      number: number
      name: string
      types: string
      ordering: string | null
    }>(
      `SELECT d.refobjid::int8::float8 AS class, ${named('fn.nspname', 'f.opfname')} AS family, m.amname AS method,
         e.kind, e.number, e.name, e.types, e.ordering
       FROM (
         SELECT 'pg_catalog.pg_amop'::pg_catalog.regclass::oid AS classid, x.oid, x.amopfamily AS family, 'OPERATOR' AS kind,
           x.amopstrategy::int4 AS number, ${operatorName('o', 'n')} AS name,
           '(' || pg_catalog.format_type(x.amoplefttype, NULL) || ', ' || pg_catalog.format_type(x.amoprighttype, NULL) || ')' AS types,
           ${named('sn.nspname', 's.opfname')} AS ordering, x.amopopr = ANY($3::oid[]) AS own
         FROM pg_catalog.pg_amop x JOIN pg_catalog.pg_operator o ON o.oid = x.amopopr
         JOIN pg_catalog.pg_namespace n ON n.oid = o.oprnamespace
         LEFT JOIN pg_catalog.pg_opfamily s ON s.oid = x.amopsortfamily
         LEFT JOIN pg_catalog.pg_namespace sn ON sn.oid = s.opfnamespace
         UNION ALL
         SELECT 'pg_catalog.pg_amproc'::pg_catalog.regclass::oid, x.oid, x.amprocfamily, 'FUNCTION', x.amprocnum::int4,
           x.amproc::oid::pg_catalog.regprocedure::text,
           '(' || pg_catalog.format_type(x.amproclefttype, NULL) || ', ' || pg_catalog.format_type(x.amprocrighttype, NULL) || ')',
           NULL, false
         FROM pg_catalog.pg_amproc x
       ) e
       JOIN pg_catalog.pg_opfamily f ON f.oid = e.family JOIN pg_catalog.pg_namespace fn ON fn.oid = f.opfnamespace
       JOIN pg_catalog.pg_am m ON m.oid = f.opfmethod
       LEFT JOIN pg_catalog.pg_depend d ON d.classid = e.classid AND d.objid = e.oid
         AND d.refclassid = 'pg_catalog.pg_opclass'::pg_catalog.regclass
       WHERE d.refobjid = ANY($2::oid[]) OR d.refobjid IS NULL AND (e.family = ANY($1::oid[]) OR e.own)
       ORDER BY f.opfname, e.kind DESC, e.number, e.types`,
      [families, classes, operators],
    )
    const written = (entry: (typeof entries)[number]): string =>
      entry.kind === 'OPERATOR'
        ? `OPERATOR ${entry.number} ${entry.name} ${entry.types}${entry.ordering === null ? '' : ` FOR ORDER BY ${entry.ordering}`}`
        : `FUNCTION ${entry.number} ${entry.types} ${entry.name}`
    const kept = entries.filter(
      (entry) =>
        supportFunctions[entry.method] !== undefined &&
        (entry.kind === 'OPERATOR' || supportFunctions[entry.method]![entry.number] !== undefined),
    )

    const classRows = await this.#query<{
      oid: number
      name: string
      default: boolean
      type: string
      method: string
      family: string
      stored: string | null
      comparison: number | null
      comparison_name: string | null
    }>(
      `SELECT c.oid::int8::float8 AS oid, ${named('n.nspname', 'c.opcname')} AS name, c.opcdefault AS default,
         pg_catalog.format_type(c.opcintype, NULL) AS type, a.amname AS method, ${named('fn.nspname', 'f.opfname')} AS family,
         CASE WHEN c.opckeytype <> 0 THEN pg_catalog.format_type(c.opckeytype, NULL) END AS stored,
         b.amproc::oid::int8::float8 AS comparison, b.amproc::oid::pg_catalog.regprocedure::text AS comparison_name
       FROM pg_catalog.pg_opclass c JOIN pg_catalog.pg_namespace n ON n.oid = c.opcnamespace
       JOIN pg_catalog.pg_am a ON a.oid = c.opcmethod
       JOIN pg_catalog.pg_opfamily f ON f.oid = c.opcfamily JOIN pg_catalog.pg_namespace fn ON fn.oid = f.opfnamespace
       LEFT JOIN LATERAL (
         SELECT x.amproc FROM pg_catalog.pg_opclass k JOIN pg_catalog.pg_am m ON m.oid = k.opcmethod AND m.amname = 'btree'
         JOIN pg_catalog.pg_amproc x ON x.amprocfamily = k.opcfamily AND x.amprocnum = 1
           AND x.amproclefttype = k.opcintype AND x.amprocrighttype = k.opcintype
         WHERE k.opcintype = c.opcintype AND k.opcdefault LIMIT 1) b ON true
       WHERE c.oid = ANY($1::oid[])`,
      [classes],
    )
    const compared = new Set<string>()
    for (const row of classRows) {
      const id = key('pg_opclass', row.oid)
      const own = kept.filter((entry) => entry.class === row.oid)
      this.#emitters.set(id, async () => {
        const items = own.map(written)
        if (supportFunctions[row.method] === undefined) {
          // The method borrows btree's handler, which needs a comparison and takes neither the
          // operators nor the support functions of the method.
          if (row.comparison !== null) await this.#emit(key('pg_proc', row.comparison))
          else if (!compared.has(row.type)) {
            compared.add(row.type)
            this.#parts.push(
              `CREATE FUNCTION pgsid_stub_compare(${row.type}, ${row.type}) RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS 'SELECT 0';`,
            )
          }
          items.push(
            `FUNCTION 1 ${row.comparison_name ?? `pgsid_stub_compare(${row.type}, ${row.type})`}`,
          )
        } else if (row.method === 'gin' && row.stored !== null) items.push(`STORAGE ${row.stored}`)
        // A class of nothing still has to say something.
        if (items.length === 0) items.push(`STORAGE ${row.type}`)
        this.#parts.push(
          `CREATE OPERATOR CLASS ${row.name}${row.default ? ' DEFAULT' : ''} FOR TYPE ${row.type} USING ${row.method} FAMILY ${row.family} AS\n  ${items.join(',\n  ')};`,
        )
      })
    }
    const loose = new Map<string, string[]>()
    for (const entry of kept.filter((item) => item.class === null)) {
      const family = `${entry.family} USING ${entry.method}`
      loose.set(family, [...(loose.get(family) ?? []), written(entry)])
    }
    for (const [family, items] of loose)
      this.#last.push(`ALTER OPERATOR FAMILY ${family} ADD\n  ${items.join(',\n  ')};`)
  }

  // -------------------------------------------------------------------------
  // Relations, and what else has a name
  // -------------------------------------------------------------------------

  async #readRelations(oids: readonly number[]): Promise<void> {
    const rows = await this.#query<{
      oid: number
      name: string
      kind: string
      method: string | null
      columns: { name: string; type: string; collation: string | null; rest: string }[]
      constraints: string[]
      foreign_keys: string[]
      indexes: string[]
      triggers: string[]
      sequence: string | null
      owned_by: string | null
    }>(
      `SELECT c.oid::int8::float8 AS oid, ${named('n.nspname', 'c.relname')} AS name, c.relkind AS kind,
         CASE WHEN c.relkind = 'r' AND a.amname <> 'heap' THEN pg_catalog.quote_ident(a.amname) END AS method,
         (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', pg_catalog.quote_ident(t.attname),
             'type', pg_catalog.format_type(t.atttypid, t.atttypmod),
             'collation', CASE WHEN t.attcollation <> 0 AND t.attcollation <> y.typcollation
               THEN t.attcollation::pg_catalog.regcollation::text END,
             'rest', CASE WHEN t.attnotnull THEN ' NOT NULL' ELSE '' END
               || CASE WHEN t.attidentity <> '' THEN ' GENERATED ' || CASE t.attidentity WHEN 'a' THEN 'ALWAYS' ELSE 'BY DEFAULT' END || ' AS IDENTITY'
                 WHEN t.attgenerated <> '' THEN ' GENERATED ALWAYS AS (' || pg_catalog.pg_get_expr(d.adbin, d.adrelid) || ') STORED'
                 WHEN d.adbin IS NOT NULL THEN ' DEFAULT ' || pg_catalog.pg_get_expr(d.adbin, d.adrelid) ELSE '' END)
             ORDER BY t.attnum), '[]')
          FROM pg_catalog.pg_attribute t JOIN pg_catalog.pg_type y ON y.oid = t.atttypid
          LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = t.attrelid AND d.adnum = t.attnum
          WHERE t.attrelid = c.oid AND t.attnum > 0 AND NOT t.attisdropped) AS columns,
         ARRAY(SELECT 'CONSTRAINT ' || pg_catalog.quote_ident(k.conname) || ' ' || pg_catalog.pg_get_constraintdef(k.oid, true)
           FROM pg_catalog.pg_constraint k WHERE k.conrelid = c.oid AND k.contype IN ('p', 'u', 'c', 'x') ORDER BY k.conname) AS constraints,
         ARRAY(SELECT 'CONSTRAINT ' || pg_catalog.quote_ident(k.conname) || ' ' || pg_catalog.pg_get_constraintdef(k.oid, true)
           FROM pg_catalog.pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'f' ORDER BY k.conname) AS foreign_keys,
         ARRAY(SELECT pg_catalog.pg_get_indexdef(i.indexrelid, 0, true) FROM pg_catalog.pg_index i
           WHERE i.indrelid = c.oid AND i.indisunique
             AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid = i.indexrelid AND k.conrelid = c.oid)
           ORDER BY i.indexrelid) AS indexes,
         ARRAY(SELECT pg_catalog.pg_get_triggerdef(g.oid, true) FROM pg_catalog.pg_trigger g
           WHERE g.tgrelid = c.oid AND NOT g.tgisinternal ORDER BY g.tgname) AS triggers,
         (SELECT 'AS ' || pg_catalog.format_type(s.seqtypid, NULL) || ' INCREMENT ' || s.seqincrement || ' MINVALUE ' || s.seqmin
             || ' MAXVALUE ' || s.seqmax || ' START ' || s.seqstart || CASE WHEN s.seqcycle THEN ' CYCLE' ELSE '' END
          FROM pg_catalog.pg_sequence s WHERE s.seqrelid = c.oid) AS sequence,
         (SELECT ${named('tn.nspname', 'tc.relname')} || '.' || pg_catalog.quote_ident(ta.attname)
          FROM pg_catalog.pg_depend o JOIN pg_catalog.pg_class tc ON tc.oid = o.refobjid
          JOIN pg_catalog.pg_namespace tn ON tn.oid = tc.relnamespace
          JOIN pg_catalog.pg_attribute ta ON ta.attrelid = tc.oid AND ta.attnum = o.refobjsubid
          WHERE o.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND o.objid = c.oid AND o.deptype = 'a'
            AND o.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass AND o.refobjsubid > 0 LIMIT 1) AS owned_by
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_catalog.pg_am a ON a.oid = c.relam
       WHERE c.oid = ANY($1::oid[]) AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
         AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend o WHERE c.relkind = 'S' AND o.deptype = 'i'
           AND o.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND o.objid = c.oid)`,
      [oids],
    )
    for (const row of rows)
      this.#emitters.set(key('pg_class', row.oid), () => {
        const collated = (column: (typeof row.columns)[number]): string =>
          column.collation === null ? '' : ` COLLATE ${column.collation}`
        if (row.kind === 'S') this.#parts.push(`CREATE SEQUENCE ${row.name} ${row.sequence};`)
        else if (row.kind === 'v' || row.kind === 'm')
          this.#parts.push(
            `CREATE ${row.kind === 'm' ? 'MATERIALIZED ' : ''}VIEW ${row.name} AS SELECT\n  ${row.columns
              .map((column) => `NULL::${column.type}${collated(column)} AS ${column.name}`)
              .join(',\n  ')};`,
          )
        else
          this.#parts.push(
            `CREATE TABLE ${row.name} (\n  ${[
              ...row.columns.map(
                (column) => `${column.name} ${column.type}${collated(column)}${column.rest}`,
              ),
              ...row.constraints,
            ].join(',\n  ')}\n)${row.method === null ? '' : ` USING ${row.method}`};`,
          )
        this.#last.push(
          ...row.indexes.map((index) => `${index};`),
          ...row.foreign_keys.map((item) => `ALTER TABLE ${row.name} ADD ${item};`),
          ...row.triggers.map((trigger) => `${trigger};`),
          ...(row.owned_by === null
            ? []
            : [`ALTER SEQUENCE ${row.name} OWNED BY ${row.owned_by};`]),
        )
      })
  }

  async #readLanguages(languages: readonly number[], wrappers: readonly number[]): Promise<void> {
    const rows = await this.#query<{ oid: number; statement: string }>(
      `SELECT oid::int8::float8 AS oid, 'CREATE ' || CASE WHEN lanpltrusted THEN 'TRUSTED ' ELSE '' END || 'LANGUAGE '
         || pg_catalog.quote_ident(lanname) || ' HANDLER ' || lanplcallfoid::pg_catalog.regproc::text || ';' AS statement
       FROM pg_catalog.pg_language WHERE oid = ANY($1::oid[]) AND lanplcallfoid <> 0`,
      [languages],
    )
    for (const row of rows)
      this.#emitters.set(key('pg_language', row.oid), () => void this.#parts.push(row.statement))
    // With no handler a foreign table is declared and not read, and with no validator any option is
    // taken.
    const wrapped = await this.#query<{ oid: number; name: string }>(
      `SELECT oid::int8::float8 AS oid, pg_catalog.quote_ident(fdwname) AS name
       FROM pg_catalog.pg_foreign_data_wrapper WHERE oid = ANY($1::oid[])`,
      [wrappers],
    )
    for (const row of wrapped)
      this.#emitters.set(
        key('pg_foreign_data_wrapper', row.oid),
        () => void this.#parts.push(`CREATE FOREIGN DATA WRAPPER ${row.name};`),
      )
  }

  async #readTextSearch(members: readonly Member[]): Promise<void> {
    // The parser borrows the server's own, whose token types a mapping can then name; a dictionary
    // of a template that does nothing knows no word.
    for (const [kind, select] of [
      [
        'pg_ts_parser',
        `SELECT x.oid, 'PARSER ' || ${named('n.nspname', 'x.prsname')}
           || ' (START = prsd_start, GETTOKEN = prsd_nexttoken, "end" = prsd_end, LEXTYPES = prsd_lextype)' AS text
         FROM pg_catalog.pg_ts_parser x JOIN pg_catalog.pg_namespace n ON n.oid = x.prsnamespace`,
      ],
      [
        'pg_ts_template',
        `SELECT x.oid, 'TEMPLATE ' || ${named('n.nspname', 'x.tmplname')}
           || CASE WHEN x.tmplinit::oid <> 0 THEN ' (INIT = ' || x.tmplinit::text || ', ' ELSE ' (' END
           || 'LEXIZE = ' || x.tmpllexize::text || ')' AS text
         FROM pg_catalog.pg_ts_template x JOIN pg_catalog.pg_namespace n ON n.oid = x.tmplnamespace`,
      ],
      [
        'pg_ts_dict',
        `SELECT x.oid, 'DICTIONARY ' || ${named('n.nspname', 'x.dictname')} || ' (TEMPLATE = '
           || ${named('tn.nspname', 't.tmplname')} || COALESCE(', ' || x.dictinitoption, '') || ')' AS text
         FROM pg_catalog.pg_ts_dict x JOIN pg_catalog.pg_namespace n ON n.oid = x.dictnamespace
         JOIN pg_catalog.pg_ts_template t ON t.oid = x.dicttemplate JOIN pg_catalog.pg_namespace tn ON tn.oid = t.tmplnamespace`,
      ],
      [
        'pg_ts_config',
        `SELECT x.oid, 'CONFIGURATION ' || ${named('n.nspname', 'x.cfgname')} || ' (PARSER = '
           || ${named('pn.nspname', 'p.prsname')} || ')' AS text
         FROM pg_catalog.pg_ts_config x JOIN pg_catalog.pg_namespace n ON n.oid = x.cfgnamespace
         JOIN pg_catalog.pg_ts_parser p ON p.oid = x.cfgparser JOIN pg_catalog.pg_namespace pn ON pn.oid = p.prsnamespace`,
      ],
    ] as const) {
      const rows = await this.#query<{ oid: number; text: string }>(
        `SELECT found.oid::int8::float8 AS oid, found.text FROM (${select}) found WHERE found.oid = ANY($1::oid[])`,
        [members.filter((member) => member.class === kind).map((member) => member.oid)],
      )
      for (const row of rows)
        this.#emitters.set(
          key(kind, row.oid),
          () => void this.#parts.push(`CREATE TEXT SEARCH ${row.text};`),
        )
    }
  }
}

// A name as a statement of the stub writes it: bare in the schema the extension is made in.
const named = (schema: string, name: string): string =>
  `CASE WHEN ${schema} = pg_catalog.current_schema() THEN '' ELSE pg_catalog.quote_ident(${schema}) || '.' END || pg_catalog.quote_ident(${name})`

const operatorName = (operator: string, schema: string): string =>
  `CASE WHEN ${schema}.nspname IN (pg_catalog.current_schema(), 'pg_catalog') THEN '' ELSE pg_catalog.quote_ident(${schema}.nspname) || '.' END || ${operator}.oprname`

const polymorphic = (type: string): boolean => /^any(?!$)\w+$/u.test(type)

// An expression of a polymorphic type, of an argument that has it or that it is built from.
const polymorphicValue = (type: string, inputs: readonly Argument[]): string | null => {
  const at = (wanted: readonly string[]): string | null => {
    const index = inputs.findIndex((item) => wanted.includes(item.type))
    return index < 0 ? null : `$${index + 1}`
  }
  const same = at([type])
  if (same !== null) return same
  const compatible = type.startsWith('anycompatible')
  const scalars = compatible
    ? ['anycompatible', 'anycompatiblenonarray']
    : ['anyelement', 'anynonarray', 'anyenum']
  const array = compatible ? 'anycompatiblearray' : 'anyarray'
  if (type === array) {
    const item = at(scalars)
    return item === null ? null : `ARRAY[${item}]`
  }
  if (!scalars.includes(type)) return null
  const item = at(scalars)
  if (item !== null) return item
  const list = at([array])
  if (list !== null) return `(${list})[1]`
  const range = at([compatible ? 'anycompatiblerange' : 'anyrange'])
  return range === null ? null : `lower(${range})`
}

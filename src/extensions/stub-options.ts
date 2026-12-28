import type { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import type { ScanToken } from 'libpg-query-scanner'
import { scanSql } from '../sql-scanner.js'
import { blank, quoteIdentifier, type ExtensionStub } from './stub-file.js'

/** An option of a statement that an extension adds, which the server without it refuses. */
export interface TakenOption {
  /** Its bytes in the statement. */
  readonly start: number
  readonly end: number
  readonly message: string
}

export interface StatementWithoutOptions {
  /** The statement with the options blanked, or null where nothing is left for it to do. */
  readonly text: string | null
  readonly taken: readonly TakenOption[]
}

type Fields = Record<string, unknown>
interface Option {
  readonly prefix: string | undefined
  readonly name: string
  readonly location: number
}
interface RelationName {
  readonly schemaname?: string
  readonly relname?: string
}

// One parenthesized list of options, and what tells whether an option of it is an extension's.
interface OptionList {
  readonly options: readonly Option[]
  // The access method an option with no prefix belongs to, or the operator class of one.
  readonly owner: () => Promise<Owner | null>
  readonly prefixed: boolean
  readonly on: 'index' | 'relation'
  // A SET or RESET of ALTER, which says nothing without its options.
  readonly command: boolean
}
interface Owner {
  readonly extension: string
  readonly is: string
}

/**
 * Takes out of a statement the storage options that a stub's extension adds: one of an access method
 * or an operator class of the stub's, and one whose prefix the stub declares. Any other stays for
 * the server to judge. The statement's text is as long as before, so every place in it is its own.
 */
export async function takeStubOptions(
  pg: Pick<PGlite, 'query'>,
  stubs: readonly ExtensionStub[],
  statement: { readonly stmt: Node; readonly start: number; readonly bytes: Buffer },
): Promise<StatementWithoutOptions | null> {
  const catalog = new StubCatalog(pg, stubs)
  const lists = optionLists(statement.stmt, catalog)
  if (lists.length === 0) return null
  // The server says of a relation that is not there what it would have said.
  const altered = (statement.stmt as { AlterTableStmt?: { relation?: unknown } }).AlterTableStmt
  if (altered && !(await catalog.has(altered.relation as RelationName))) return null
  const installed = new Set(
    (
      await pg.query<{ name: string }>(
        'SELECT extname AS name FROM pg_catalog.pg_extension WHERE extname = ANY($1::text[])',
        [stubs.map((stub) => stub.name)],
      )
    ).rows.map((row) => row.name),
  )
  const prefixOwners = new Map(
    stubs
      .filter((stub) => installed.has(stub.name))
      .flatMap((stub) => stub.optionPrefixes.map((prefix) => [prefix, stub.name] as const)),
  )
  const scan = await scanSql(statement.bytes.toString('utf8'))
  if ('error' in scan) return null
  const tokens = scan.tokens.filter(
    ({ tokenName }) => tokenName !== 'SQL_COMMENT' && tokenName !== 'C_COMMENT',
  )
  const bytes = Buffer.from(statement.bytes)
  const taken: TakenOption[] = []
  const emptied: ParenthesizedList[] = []
  for (const list of lists) {
    const written = parenthesized(
      tokens,
      list.options.map((option) => option.location - statement.start),
    )
    const gone: boolean[] = []
    for (const [index, option] of list.options.entries()) {
      let reason: string | null = null
      if (option.prefix === undefined) {
        const owner = await list.owner()
        if (owner) reason = `${owner.is} is of the stub of extension "${owner.extension}"`
      } else if (list.prefixed && prefixOwners.has(option.prefix))
        reason = `the stub of extension "${prefixOwners.get(option.prefix)!}" declares its prefix`
      gone.push(reason !== null)
      if (reason === null) continue
      const name = [option.prefix, option.name].filter((part) => part !== undefined).join('.')
      taken.push({
        ...written.items[index]!,
        message: `Option ${name} is left out of the analysis, since ${reason} and nothing here knows what it does.${
          list.on === 'relation'
            ? ' Where it changes columns, as an option that makes a hypertable sets NOT NULL, the generated code does not show it'
            : ''
        }`,
      })
    }
    if (gone.every(Boolean)) {
      if (list.command) emptied.push(written)
      else blank(bytes, written.keyword ?? written.open, written.close)
      continue
    }
    for (const [index, item] of written.items.entries()) {
      if (gone[index]) blank(bytes, item.start, item.end)
      const comma = written.commas[index]
      if (comma && (gone[index] || gone.slice(index + 1).every(Boolean)))
        blank(bytes, comma.start, comma.end)
    }
  }
  if (taken.length === 0) return null
  if (emptied.length > 0) {
    const commands = commandRanges(tokens, emptied)
    if (commands.every(({ emptied: gone }) => gone)) return { text: null, taken }
    for (const [index, command] of commands.entries()) {
      if (command.emptied) blank(bytes, command.start, command.end)
      if (command.comma && (command.emptied || commands.slice(index + 1).every((c) => c.emptied)))
        blank(bytes, command.comma.start, command.comma.end)
    }
  }
  return { text: bytes.toString('utf8'), taken }
}

// ---------------------------------------------------------------------------
// The lists of a statement
// ---------------------------------------------------------------------------

const optionLists = (stmt: Node, catalog: StubCatalog): OptionList[] => {
  const node = stmt as unknown as Record<string, Fields | undefined>
  const none = async () => null
  const list = (
    items: unknown,
    of: Partial<OptionList> & Pick<OptionList, 'on'>,
  ): readonly OptionList[] => {
    const options = readOptions(items)
    return options.length === 0
      ? []
      : [{ options, owner: none, prefixed: true, command: false, ...of }]
  }
  const elements = (items: unknown, method: string): OptionList[] =>
    nodes(items, 'IndexElem').flatMap((element) =>
      list(element['opclassopts'], {
        on: 'index',
        prefixed: false,
        owner: () => catalog.operatorClass(names(element['opclass']), method),
      }),
    )
  const constraint = (item: Fields): OptionList[] => {
    // An exclusion constraint names its method; a unique one's index is a btree.
    const method = (item['access_method'] as string | undefined) ?? 'btree'
    const excluded = ((item['exclusions'] as { List?: { items?: unknown[] } }[] | undefined) ?? [])
      .flatMap((pair) => pair.List?.items ?? [])
      .flatMap((part) => elements([part], method))
    return [
      ...excluded,
      ...list(item['options'], { on: 'index', owner: () => catalog.method(method) }),
    ]
  }
  const column = (item: Fields): OptionList[] =>
    nodes(item['constraints'], 'Constraint').flatMap(constraint)

  if (node['IndexStmt']) {
    const index = node['IndexStmt']
    const method = (index['accessMethod'] as string | undefined) ?? 'btree'
    return [
      ...elements(index['indexParams'], method),
      ...list(index['options'], { on: 'index', owner: () => catalog.method(method) }),
    ]
  }
  if (node['CreateStmt']) {
    const table = node['CreateStmt']
    const parents = nodes(table['inhRelations'], 'RangeVar') as RelationName[]
    return [
      ...nodes(table['tableElts'], 'Constraint').flatMap(constraint),
      ...nodes(table['tableElts'], 'ColumnDef').flatMap(column),
      ...nodes(table['constraints'], 'Constraint').flatMap(constraint),
      ...list(table['options'], {
        on: 'relation',
        owner: () =>
          catalog.newTable(
            table['accessMethod'] as string | undefined,
            table['partbound'] ? parents[0] : undefined,
          ),
      }),
    ]
  }
  if (node['CreateTableAsStmt']) {
    const into = node['CreateTableAsStmt']['into'] as Fields
    return [
      ...list(into['options'], {
        on: 'relation',
        owner: () => catalog.newTable(into['accessMethod'] as string | undefined, undefined),
      }),
    ]
  }
  if (node['AlterTableStmt']) {
    const alter = node['AlterTableStmt']
    const relation = alter['relation'] as RelationName
    const on = alter['objtype'] === 'OBJECT_INDEX' ? 'index' : 'relation'
    const commands = nodes(alter['cmds'], 'AlterTableCmd')
    const set = commands.find((command) => command['subtype'] === 'AT_SetAccessMethod')
    return commands.flatMap((command): readonly OptionList[] => {
      const def = command['def'] as Record<string, Fields> | undefined
      switch (command['subtype']) {
        case 'AT_SetRelOptions':
        case 'AT_ResetRelOptions':
          return list(def?.['List']?.['items'], {
            on,
            command: true,
            owner: () =>
              set?.['name'] === undefined
                ? catalog.relation(relation)
                : catalog.method(set['name'] as string),
          })
        case 'AT_SetOptions':
        case 'AT_ResetOptions':
          return list(def?.['List']?.['items'], { on, command: true })
        case 'AT_AddConstraint':
          return def?.['Constraint'] ? constraint(def['Constraint']) : []
        case 'AT_AddColumn':
          return def?.['ColumnDef'] ? column(def['ColumnDef']) : []
        default:
          return []
      }
    })
  }
  if (node['CreateSchemaStmt'])
    return ((node['CreateSchemaStmt']['schemaElts'] as Node[] | undefined) ?? []).flatMap(
      (element) => optionLists(element, catalog),
    )
  return []
}

const nodes = (items: unknown, kind: string): Fields[] =>
  ((items as Record<string, Fields>[] | undefined) ?? []).flatMap((item) =>
    item[kind] ? [item[kind]] : [],
  )

const names = (items: unknown): string[] =>
  nodes(items, 'String').map((item) => (item['sval'] as string | undefined) ?? '')

const readOptions = (items: unknown): Option[] =>
  nodes(items, 'DefElem').map((item) => ({
    prefix: item['defnamespace'] as string | undefined,
    name: (item['defname'] as string | undefined) ?? '',
    location: (item['location'] as number | undefined) ?? 0,
  }))

// ---------------------------------------------------------------------------
// What the catalog tells of the stubs
// ---------------------------------------------------------------------------

class StubCatalog {
  readonly #names: readonly string[]
  constructor(
    private readonly pg: Pick<PGlite, 'query'>,
    stubs: readonly ExtensionStub[],
  ) {
    this.#names = stubs.map((stub) => stub.name)
  }

  // The access method of a name, where a stub made it.
  method(name: string): Promise<Owner | null> {
    return this.#owner(
      `SELECT e.extname AS extension, 'its access method ' || a.amname AS "is"
       FROM pg_catalog.pg_am a
       JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_am'::pg_catalog.regclass AND d.objid = a.oid
       JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
       WHERE d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND d.deptype = 'e'
         AND e.extname = ANY($1::text[]) AND a.amname = $2`,
      [name],
    )
  }

  async operatorClass(names: readonly string[], method: string): Promise<Owner | null> {
    const schema = names.length > 1 ? names[names.length - 2]! : null
    return (
      (await this.method(method)) ??
      this.#owner(
        `SELECT e.extname AS extension, 'its operator class ' || c.opcname AS "is"
         FROM pg_catalog.pg_opclass c
         JOIN pg_catalog.pg_am a ON a.oid = c.opcmethod
         JOIN pg_catalog.pg_namespace n ON n.oid = c.opcnamespace
         JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_opclass'::pg_catalog.regclass AND d.objid = c.oid
         JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
         WHERE d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND d.deptype = 'e'
           AND e.extname = ANY($1::text[]) AND c.opcname = $2 AND a.amname = $3
           AND (n.nspname = $4 OR $4 IS NULL AND pg_catalog.pg_opclass_is_visible(c.oid))`,
        [names.at(-1) ?? '', method, schema],
      )
    )
  }

  async relation(relation: RelationName): Promise<Owner | null> {
    const method = await this.#relationMethod(relation)
    return method === null ? null : this.method(method)
  }

  async has(relation: RelationName): Promise<boolean> {
    const { rows } = await this.pg.query<{ found: boolean }>(
      'SELECT pg_catalog.to_regclass($1) IS NOT NULL AS found',
      [relationText(relation)],
    )
    return rows[0]!.found
  }

  // The method of a table a statement makes: the one it names, else its partitioned table's, else
  // the session's default.
  async newTable(
    named: string | undefined,
    parent: RelationName | undefined,
  ): Promise<Owner | null> {
    const method =
      named ??
      (parent && (await this.#relationMethod(parent))) ??
      (
        await this.pg.query<{ method: string }>(
          `SELECT pg_catalog.current_setting('default_table_access_method') AS method`,
        )
      ).rows[0]!.method
    return this.method(method)
  }

  async #relationMethod(relation: RelationName): Promise<string | null> {
    const { rows } = await this.pg.query<{ method: string }>(
      `SELECT a.amname AS method FROM pg_catalog.pg_class c JOIN pg_catalog.pg_am a ON a.oid = c.relam
       WHERE c.oid = pg_catalog.to_regclass($1)`,
      [relationText(relation)],
    )
    return rows[0]?.method ?? null
  }

  async #owner(sql: string, parameters: readonly unknown[]): Promise<Owner | null> {
    return (await this.pg.query<Owner>(sql, [this.#names, ...parameters])).rows[0] ?? null
  }
}

const relationText = ({ schemaname, relname = '' }: RelationName): string =>
  [...(schemaname ? [schemaname] : []), relname].map(quoteIdentifier).join('.')

// ---------------------------------------------------------------------------
// Where the lists stand in the text
// ---------------------------------------------------------------------------

interface Place {
  readonly start: number
  readonly end: number
}
interface ParenthesizedList {
  readonly open: number
  readonly close: number
  // The WITH before the list; an operator class's options and those of ALTER have none.
  readonly keyword: number | undefined
  readonly items: readonly Place[]
  readonly commas: readonly (Place | undefined)[]
}

const parenthesized = (
  tokens: readonly ScanToken[],
  starts: readonly number[],
): ParenthesizedList => {
  const items: Place[] = []
  const commas: (Place | undefined)[] = []
  let close = 0
  for (const start of starts) {
    let index = tokens.findIndex((token) => token.start === start)
    let depth = 0
    for (; ; index++) {
      const { text } = tokens[index]!
      if (depth === 0 && (text === ',' || text === ')')) break
      if (text === '(') depth++
      else if (text === ')') depth--
    }
    items.push({ start, end: tokens[index - 1]!.end })
    commas.push(tokens[index]!.text === ',' ? tokens[index] : undefined)
    close = tokens[index]!.end
  }
  const first = tokens.findIndex((token) => token.start === starts[0])
  const before = tokens[first - 2]
  return {
    open: tokens[first - 1]!.start,
    close,
    keyword:
      before?.text.toLowerCase() === 'with' && before.tokenName !== 'IDENT'
        ? before.start
        : undefined,
    items,
    commas,
  }
}

interface AlterCommand extends Place {
  readonly emptied: boolean
  readonly comma: Place | undefined
}

// The commands of an ALTER, parted by the commas outside parentheses. The first begins at the SET or
// RESET of its own list, or the ALTER of a column's, since the relation's name comes before it.
const commandRanges = (
  tokens: readonly ScanToken[],
  emptied: readonly ParenthesizedList[],
): AlterCommand[] => {
  const commands: AlterCommand[] = []
  let depth = 0
  let from = 0
  for (const [index, token] of tokens.entries()) {
    if (token.text === '(') depth++
    else if (token.text === ')') depth--
    const last = index === tokens.length - 1
    if (!last && !(depth === 0 && token.text === ',')) continue
    const end = last ? token.end : tokens[index - 1]!.end
    const start = tokens[from]!.start
    const list = emptied.find((item) => item.open >= start && item.close <= end)
    commands.push({
      start: list && commands.length === 0 ? firstCommand(tokens, list) : start,
      end,
      emptied: list !== undefined,
      comma: last ? undefined : token,
    })
    from = index + 1
  }
  return commands
}

const firstCommand = (tokens: readonly ScanToken[], list: ParenthesizedList): number => {
  const word = tokens.findIndex((token) => token.start === list.open) - 1
  const keyword = (at: number, text: string): boolean =>
    tokens[at]?.tokenName !== 'IDENT' && tokens[at]?.text.toLowerCase() === text
  // ALTER [COLUMN] name SET (…), where the relation's name may be what is written before.
  const alter = keyword(word - 2, 'column') ? word - 3 : word - 2
  return tokens[alter > 0 && keyword(alter, 'alter') ? alter : word]!.start
}

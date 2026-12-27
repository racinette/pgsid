import type { ScanToken } from 'libpg-query-scanner'
import {
  markedDeclaration,
  markedSection,
  type Declaration,
  type DeclaredBody,
} from './declarations.js'

/** What a name of the body stands for. A `text` is a constant that is never NULL. */
export type Binding =
  | { readonly kind: 'slot'; readonly slot: number }
  | { readonly kind: 'text' }
  | { readonly kind: 'unknown' }

/** The names visible at a place of the body, innermost first. */
export interface Names {
  readonly label: string | null
  readonly names: ReadonlyMap<string, Binding>
  readonly outer: Names | null
}

/**
 * plpgsql_ns_lookup: what a name of one to three parts stands for and how many of the parts name
 * it. The parts that are left name a field, which only a record has.
 */
export function lookupName(
  names: Names,
  parts: readonly string[],
  isRecord: (slot: number) => boolean,
): { readonly binding: Binding; readonly used: number } | null {
  const [first, second, third] = parts
  const takesField = (binding: Binding) => binding.kind === 'slot' && isRecord(binding.slot)
  for (let level: Names | null = names; level; level = level.outer) {
    const binding = level.names.get(first ?? '')
    if (binding && (second === undefined || takesField(binding))) return { binding, used: 1 }
    if (second !== undefined && level.label === first) {
      const qualified = level.names.get(second)
      if (qualified && (third === undefined || takesField(qualified)))
        return { binding: qualified, used: 2 }
    }
  }
  return null
}

export interface Expression {
  readonly text: string
  readonly names: Names
}

/** Where a value is put. A field may be of a record whose fields are not known. */
export type Target =
  | { readonly kind: 'slot'; readonly slot: number }
  | { readonly kind: 'field'; readonly slot: number; readonly field: string }
  /** An element or a part of the value, as `list[1]` or `row.part.city`. */
  | { readonly kind: 'part'; readonly slot: number; readonly field: string | null }
  | { readonly kind: 'none' }

export type Statement =
  | { readonly kind: 'block'; readonly label: string | null; readonly block: Block }
  | { readonly kind: 'assign'; readonly target: Target; readonly value: Expression }
  | {
      readonly kind: 'if'
      readonly branches: readonly { readonly when: Expression; readonly then: Statements }[]
      readonly otherwise: Statements
    }
  | {
      readonly kind: 'case'
      readonly subject: { readonly slot: number; readonly value: Expression } | null
      readonly branches: readonly { readonly when: Expression; readonly then: Statements }[]
      readonly otherwise: Statements | null
    }
  | { readonly kind: 'loop'; readonly label: string | null; readonly body: Statements }
  | {
      readonly kind: 'while'
      readonly label: string | null
      readonly condition: Expression
      readonly body: Statements
    }
  | {
      readonly kind: 'for-integer'
      readonly label: string | null
      readonly slot: number
      readonly body: Statements
    }
  | {
      readonly kind: 'for-query'
      readonly label: string | null
      readonly targets: Targets
      /** Null where the query is made when the statement runs. */
      readonly query: Expression | null
      /** The cursor variable the loop opens. */
      readonly cursor: number | null
      readonly body: Statements
    }
  | {
      readonly kind: 'foreach'
      readonly label: string | null
      readonly target: Target
      readonly slice: boolean
      readonly array: Expression
      readonly body: Statements
    }
  | {
      readonly kind: 'exit' | 'continue'
      readonly label: string | null
      readonly when: Expression | null
    }
  | { readonly kind: 'return'; readonly value: Expression | null; readonly slot: number | null }
  | {
      readonly kind: 'return-next'
      readonly value: Expression | null
      readonly slot: number | null
    }
  | { readonly kind: 'return-query'; readonly query: Expression | null }
  | { readonly kind: 'raise'; readonly ends: boolean }
  | {
      readonly kind: 'sql'
      readonly query: Expression
      readonly into: Targets | null
      readonly strict: boolean
    }
  | {
      readonly kind: 'execute'
      readonly text: Expression
      readonly into: Targets | null
      readonly strict: boolean
    }
  | { readonly kind: 'perform'; readonly query: Expression }
  | { readonly kind: 'call'; readonly query: Expression }
  | { readonly kind: 'diagnostics'; readonly targets: readonly Target[] }
  | { readonly kind: 'fetch'; readonly into: Targets | null }
  | { readonly kind: 'open'; readonly cursor: number }
  | { readonly kind: 'nothing' }

export type Statements = readonly Statement[]

/** One record that takes a whole row, or a place for each column. */
export type Targets =
  | { readonly kind: 'record'; readonly slot: number }
  | { readonly kind: 'row'; readonly targets: readonly Target[] }

export interface Block {
  readonly initials: readonly {
    readonly slot: number
    readonly value: Expression | null
  }[]
  readonly body: Statements
  readonly handlers: readonly Statements[] | null
}

/** A variable: an argument by its position among all, or one the body declares. */
export interface Slot {
  readonly name: string
  readonly record: boolean
  readonly origin:
    | { readonly kind: 'argument'; readonly index: number }
    | { readonly kind: 'declared'; readonly declaration: number }
    | { readonly kind: 'record' }
    | { readonly kind: 'found' }
    | { readonly kind: 'integer' }
    | { readonly kind: 'cursor' }
    /** SQLSTATE or SQLERRM of a handler. */
    | { readonly kind: 'message' }
    | { readonly kind: 'other' }
}

export interface Tree {
  readonly slots: readonly Slot[]
  readonly found: number
  readonly body: Statements
  /** The names each declared variable's type and default are read with, in the order declared. */
  readonly declared: ReadonlyMap<number, Names>
}

/** A form of the parser's tree this reading does not know. */
export class UnreadTree extends Error {}

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields =>
  value && typeof value === 'object' ? (value as Fields) : {}
const only = (value: unknown): readonly [string, Fields] => {
  const entry = Object.entries(fields(value))[0]
  if (!entry) throw new UnreadTree('an empty node')
  return [entry[0], fields(entry[1])]
}
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])
// The parser leaves out a number that is 0.
const number = (value: unknown): number => (typeof value === 'number' ? value : 0)
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/**
 * Reads the parser's tree of a function whose arguments are named `args`, with every name bound to
 * what it stands for where it is used, as plpgsql_ns_lookup binds it.
 */
export function readTree(
  parsed: unknown,
  declared: DeclaredBody,
  functionName: string,
  args: readonly string[],
  scan: (text: string) => readonly ScanToken[] | null,
): Tree {
  const routine = fields(fields(list(fields(parsed)['plpgsql_funcs'])[0])['PLpgSQL_function'])
  const datums = list(routine['datums']).map(only)
  if (datums.length === 0) throw new UnreadTree('no variables')
  const declarations = declared.sections.flat()

  const found = datums.findIndex(
    ([, datum], index) => index >= args.length && datum['refname'] === 'found',
  )
  if (found < 0) throw new UnreadTree('no FOUND')
  const cursorOrder: number[] = []
  const slotOfDeclaration = new Map<number, number>()
  const slots = datums.map(([kind, datum], index): Slot => {
    const name = text(datum['refname']) ?? ''
    const record = kind === 'PLpgSQL_rec'
    if (index < args.length) return { name, record, origin: { kind: 'argument', index } }
    if (index === found) return { name, record, origin: { kind: 'found' } }
    const type = text(fields(fields(datum['datatype'])['PLpgSQL_type'])['typname']) ?? ''
    const mark = markedDeclaration(type)
    if (mark !== null) {
      slotOfDeclaration.set(mark, index)
      return { name, record, origin: { kind: 'declared', declaration: mark } }
    }
    if (type === 'refcursor') {
      cursorOrder.push(index)
      return { name, record, origin: { kind: 'cursor' } }
    }
    if (record) return { name, record, origin: { kind: 'record' } }
    if (kind === 'PLpgSQL_var' && type === 'integer' && !name.startsWith('__Case__'))
      return { name, record, origin: { kind: 'integer' } }
    if (name === 'sqlstate' || name === 'sqlerrm')
      return { name, record, origin: { kind: 'message' } }
    return { name, record, origin: { kind: 'other' } }
  })
  // The declarations the parser holds as cursor variables, which carry no mark.
  let cursors = 0
  declarations.forEach((declaration, index) => {
    if (declaration.kind === 'alias' || slotOfDeclaration.has(index)) return
    const slot = cursorOrder[cursors++]
    if (slot === undefined) throw new UnreadTree('a declaration without a variable')
    slotOfDeclaration.set(index, slot)
  })
  const aliases = list(routine['aliases']).map((alias) => only(alias)[1])

  const integerSlots = slots.flatMap((slot, index) =>
    slot.origin.kind === 'integer' ? [index] : [],
  )
  const cursorQueries = new Map<number, Expression | null>()
  const declaredWith = new Map<number, Names>()

  const target = (varno: number): Target => {
    const datum = datums[varno]
    if (!datum) throw new UnreadTree('a variable that is not there')
    return datum[0] === 'PLpgSQL_recfield'
      ? {
          kind: 'field',
          slot: number(datum[1]['recparentno']),
          field: text(datum[1]['fieldname']) ?? '',
        }
      : { kind: 'slot', slot: varno }
  }
  const targets = (node: unknown): Targets => {
    const [kind, value] = only(node)
    if (kind === 'PLpgSQL_rec') return { kind: 'record', slot: number(value['dno']) }
    if (kind !== 'PLpgSQL_row') throw new UnreadTree(`a target ${kind}`)
    return {
      kind: 'row',
      targets: list(value['fields']).map((field) =>
        field === null || fields(field)['name'] === undefined
          ? { kind: 'none' }
          : target(number(fields(field)['varno'])),
      ),
    }
  }
  const expression = (node: unknown, names: Names): Expression => {
    const [, value] = only(node)
    return { text: text(value['query']) ?? '', names }
  }
  const optional = (node: unknown, names: Names): Expression | null =>
    node === undefined ? null : expression(node, names)

  const inner = (
    outer: Names,
    label: string | null,
    names: ReadonlyMap<string, Binding> = new Map(),
  ): Names => ({ label, names, outer })

  // The parser gives an assignment's text whole, `target := value`, and the variable or the field
  // assigned to, not whether an element or a deeper field of it is.
  const assignment = (varno: number, written: Expression): Statement => {
    const tokens = scan(written.text)
    if (!tokens) throw new UnreadTree('an assignment')
    let depth = 0
    let at = 0
    for (; at < tokens.length; at++) {
      const token = tokens[at]!.text
      if (depth === 0 && (token === ':=' || token === '=')) break
      if (token === '[' || token === '(') depth++
      if (token === ']' || token === ')') depth--
    }
    if (at === tokens.length) throw new UnreadTree('an assignment')
    const path = tokens.slice(0, at)
    const value: Expression = {
      text: Buffer.from(written.text).subarray(tokens[at]!.end).toString('utf8'),
      names: written.names,
    }
    const whole = target(varno)
    if (whole.kind !== 'slot' && whole.kind !== 'field') throw new UnreadTree('an assignment')
    const part: Target = {
      kind: 'part',
      slot: whole.slot,
      field: whole.kind === 'field' ? whole.field : null,
    }
    if (path.some((token) => token.text === '[')) return { kind: 'assign', target: part, value }
    const parts = path
      .filter((token) => token.text !== '.')
      .map(({ text: name }) =>
        name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name.toLowerCase(),
      )
    const named = lookupName(written.names, parts, (slot) => slots[slot]!.record)
    if (named?.binding.kind !== 'slot' || named.binding.slot !== whole.slot)
      throw new UnreadTree('an assignment')
    const exact = named.used + (whole.kind === 'field' ? 1 : 0) === parts.length
    return { kind: 'assign', target: exact ? whole : part, value }
  }

  let aliasAt = 0
  let declarationAt = 0

  const readBlock = (value: Fields, outer: Names): Statement => {
    const label = text(value['label'])
    let body = list(value['body'])
    const names = new Map<string, Binding>()
    const scope = inner(outer, label, names)
    const initials: { slot: number; value: Expression | null }[] = []
    const mark =
      body.length > 0 && 'PLpgSQL_stmt_assert' in fields(body[0])
        ? markedSection(
            text(fields(fields(only(body[0])[1]['cond'])['PLpgSQL_expr'])['query']) ?? '',
          )
        : null
    if (mark !== null) {
      body = body.slice(1)
      const section: readonly Declaration[] | undefined = declared.sections[mark]
      if (!section) throw new UnreadTree('a section that is not there')
      declarationAt = declared.sections.slice(0, mark).flat().length
      for (const declaration of section) {
        const index = declarationAt++
        if (declaration.kind === 'alias') {
          const alias = aliases[aliasAt++]
          if (!alias) throw new UnreadTree('an alias that is not there')
          names.set(text(alias['name']) ?? '', { kind: 'slot', slot: number(alias['varno']) })
          continue
        }
        const slot = slotOfDeclaration.get(index)!
        // A default sees the names declared before it, not its own.
        const before = inner(outer, label, new Map(names))
        declaredWith.set(slot, before)
        const name = slots[slot]!.name
        if (declaration.kind === 'cursor') {
          const query = datums[slot]![1]['cursor_explicit_expr']
          const row = datums[slot]![1]['cursor_explicit_argrow']
          const parameters = new Map<string, Binding>()
          if (typeof row === 'number' && row >= 0)
            for (const field of list(datums[row]?.[1]['fields']))
              parameters.set(text(fields(field)['name']) ?? '', { kind: 'unknown' })
          cursorQueries.set(slot, optional(query, inner(before, null, parameters)))
        } else {
          initials.push({
            slot,
            value:
              declaration.initial === null ? null : { text: declaration.initial, names: before },
          })
        }
        names.set(name, { kind: 'slot', slot })
      }
    }
    const read = statements(body, scope)
    const exceptions = value['exceptions']
    const handlers =
      exceptions === undefined
        ? null
        : list(only(exceptions)[1]['exc_list']).map((handler) =>
            statements(
              only(handler)[1]['action'],
              inner(
                scope,
                null,
                new Map<string, Binding>([
                  ['sqlstate', { kind: 'text' }],
                  ['sqlerrm', { kind: 'text' }],
                ]),
              ),
            ),
          )
    return { kind: 'block', label, block: { initials, body: read, handlers } }
  }

  const branches = (nodes: readonly unknown[], when: string, names: Names) =>
    nodes.map((node) => {
      const [, value] = only(node)
      return { when: expression(value[when], names), then: statements(value['stmts'], names) }
    })

  const read = (node: unknown, names: Names): Statement => {
    const [kind, value] = only(node)
    const label = text(value['label'])
    const loopNames = inner(names, label)
    switch (kind) {
      case 'PLpgSQL_stmt_block':
        return readBlock(value, names)
      case 'PLpgSQL_stmt_assign':
        return assignment(number(value['varno']), expression(value['expr'], names))
      case 'PLpgSQL_stmt_if':
        return {
          kind: 'if',
          branches: [
            { when: expression(value['cond'], names), then: statements(value['then_body'], names) },
            ...branches(list(value['elsif_list']), 'cond', names),
          ],
          otherwise: statements(value['else_body'], names),
        }
      case 'PLpgSQL_stmt_case': {
        const subject =
          value['t_expr'] === undefined
            ? null
            : { slot: number(value['t_varno']), value: expression(value['t_expr'], names) }
        const inside =
          subject === null
            ? names
            : inner(
                names,
                null,
                new Map<string, Binding>([
                  [slots[subject.slot]!.name, { kind: 'slot', slot: subject.slot }],
                ]),
              )
        return {
          kind: 'case',
          subject,
          branches: list(value['case_when_list']).map((branch) => {
            const [, when] = only(branch)
            return {
              when: expression(when['expr'], inside),
              then: statements(when['stmts'], names),
            }
          }),
          otherwise: value['have_else'] === true ? statements(value['else_stmts'], names) : null,
        }
      }
      case 'PLpgSQL_stmt_loop':
        return { kind: 'loop', label, body: statements(value['body'], loopNames) }
      case 'PLpgSQL_stmt_while':
        return {
          kind: 'while',
          label,
          condition: expression(value['cond'], loopNames),
          body: statements(value['body'], loopNames),
        }
      case 'PLpgSQL_stmt_fori': {
        const name = text(only(value['var'])[1]['refname']) ?? ''
        const at = integerSlots.findIndex((slot) => slots[slot]!.name === name)
        if (at < 0) throw new UnreadTree('a loop variable that is not there')
        const slot = integerSlots.splice(at, 1)[0]!
        return {
          kind: 'for-integer',
          label,
          slot,
          body: statements(
            value['body'],
            inner(names, label, new Map([[name, { kind: 'slot', slot }]])),
          ),
        }
      }
      case 'PLpgSQL_stmt_fors':
        return {
          kind: 'for-query',
          label,
          targets: targets(value['var']),
          query: expression(value['query'], loopNames),
          cursor: null,
          body: statements(value['body'], loopNames),
        }
      case 'PLpgSQL_stmt_dynfors':
        return {
          kind: 'for-query',
          label,
          targets: targets(value['var']),
          query: null,
          cursor: null,
          body: statements(value['body'], loopNames),
        }
      case 'PLpgSQL_stmt_forc': {
        const into = targets(value['var'])
        if (into.kind !== 'record') throw new UnreadTree('a cursor loop without its record')
        return {
          kind: 'for-query',
          label,
          targets: into,
          query: cursorQueries.get(number(value['curvar'])) ?? null,
          cursor: number(value['curvar']),
          body: statements(
            value['body'],
            inner(
              names,
              label,
              new Map([[slots[into.slot]!.name, { kind: 'slot', slot: into.slot }]]),
            ),
          ),
        }
      }
      case 'PLpgSQL_stmt_foreach_a':
        return {
          kind: 'foreach',
          label,
          target: target(number(value['varno'])),
          slice: number(value['slice']) > 0,
          array: expression(value['expr'], loopNames),
          body: statements(value['body'], loopNames),
        }
      case 'PLpgSQL_stmt_exit':
        return {
          kind: value['is_exit'] === true ? 'exit' : 'continue',
          label,
          when: optional(value['cond'], names),
        }
      case 'PLpgSQL_stmt_return':
      case 'PLpgSQL_stmt_return_next': {
        const varno = value['retvarno']
        return {
          kind: kind === 'PLpgSQL_stmt_return' ? 'return' : 'return-next',
          value: optional(value['expr'], names),
          slot: typeof varno === 'number' && varno >= 0 ? varno : null,
        }
      }
      case 'PLpgSQL_stmt_return_query':
        return { kind: 'return-query', query: optional(value['query'], names) }
      case 'PLpgSQL_stmt_raise':
        return { kind: 'raise', ends: number(value['elog_level']) >= 21 }
      case 'PLpgSQL_stmt_execsql':
        return {
          kind: 'sql',
          query: expression(value['sqlstmt'], names),
          into: value['into'] === true ? targets(value['target']) : null,
          strict: value['strict'] === true,
        }
      case 'PLpgSQL_stmt_dynexecute':
        return {
          kind: 'execute',
          text: expression(value['query'], names),
          into: value['into'] === true ? targets(value['target']) : null,
          strict: value['strict'] === true,
        }
      case 'PLpgSQL_stmt_perform':
        return { kind: 'perform', query: expression(value['expr'], names) }
      case 'PLpgSQL_stmt_call':
        return { kind: 'call', query: expression(value['expr'], names) }
      case 'PLpgSQL_stmt_getdiag':
        return {
          kind: 'diagnostics',
          targets: list(value['diag_items']).map((item) => target(number(only(item)[1]['target']))),
        }
      case 'PLpgSQL_stmt_fetch':
        return {
          kind: 'fetch',
          into: value['is_move'] === true ? null : targets(value['target']),
        }
      case 'PLpgSQL_stmt_open':
        return { kind: 'open', cursor: number(value['curvar']) }
      case 'PLpgSQL_stmt_assert':
      case 'PLpgSQL_stmt_close':
      case 'PLpgSQL_stmt_commit':
      case 'PLpgSQL_stmt_rollback':
        return { kind: 'nothing' }
      default:
        throw new UnreadTree(`a statement ${kind}`)
    }
  }
  const statements = (nodes: unknown, names: Names): Statements =>
    list(nodes).map((node) => read(node, names))

  const outermost = new Map<string, Binding>()
  args.forEach((name, slot) => {
    if (name !== '') outermost.set(name, { kind: 'slot', slot })
    outermost.set(`$${slot + 1}`, { kind: 'slot', slot })
  })
  outermost.set('found', { kind: 'slot', slot: found })
  const body = read(routine['action'], { label: functionName, names: outermost, outer: null })
  return { slots, found, body: [body], declared: declaredWith }
}

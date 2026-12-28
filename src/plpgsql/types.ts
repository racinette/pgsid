import {
  deploymentTypeHolder,
  parsedTypeName,
  printedTypeReference,
  quotedIdentifier,
} from '../catalog/type-lookup.js'
import type { CatalogSnapshot } from '../catalog/types.js'
import { splitQualifiedName } from '../catalog/qualified-name.js'
import { rowTypeColumns } from '../query/function-columns.js'
import type { NullabilityCatalog } from '../query/types.js'

/** The type of a variable; its name is as the catalog snapshot prints it, null where not known. */
export type VariableType =
  | { readonly kind: 'scalar'; readonly name: string | null; readonly limit: number | null }
  | {
      readonly kind: 'row'
      readonly name: string | null
      /** The fields of a declared row type, or null for a record, which has what it is given. */
      readonly fields: readonly { readonly name: string; readonly type: string | null }[] | null
    }

export const UNKNOWN_TYPE: VariableType = { kind: 'scalar', name: null, limit: null }
const RECORD: VariableType = { kind: 'row', name: null, fields: null }

/** What the values of a type are to a comparison of their texts, where one decides equality. */
export type LiteralKind =
  | { readonly kind: 'text'; readonly limit: number | null }
  | { readonly kind: 'enum'; readonly labels: readonly string[] }
  | { readonly kind: 'integer' }
  | { readonly kind: 'boolean' }

const INTEGERS = new Set(['smallint', 'integer', 'bigint'])

export class TypeReader {
  private readonly holds: (schema: string, name: string) => boolean

  constructor(
    private readonly snapshot: CatalogSnapshot,
    private readonly searchPath: readonly string[],
    private readonly catalog: NullabilityCatalog,
  ) {
    this.holds = deploymentTypeHolder(snapshot)
  }

  /** A type as a declaration writes it; `variable` answers for `name%TYPE` of a variable. */
  written(text: string, variable: (parts: readonly string[]) => VariableType | null): VariableType {
    const reference = /^(.*?)\s*%\s*(type|rowtype)\s*((?:\[\s*\d*\s*\]|array)*)\s*$/isu.exec(text)
    if (reference) {
      const parts = nameParts(reference[1]!)
      const array = reference[3] !== ''
      if (reference[2]!.toLowerCase() === 'rowtype') return this.relationRow(parts)
      const type = variable(parts) ?? this.columnType(parts)
      return array
        ? { kind: 'scalar', name: type.name === null ? null : `${type.name}[]`, limit: null }
        : type
    }
    if (text.toLowerCase() === 'record') return RECORD
    return this.under(text, this.searchPath)
  }

  /** A type as the catalog snapshot prints it. */
  printed(text: string): VariableType {
    if (text === 'record') return RECORD
    return this.under(text, [])
  }

  /** The fields of a type's row, or null for a type without. */
  private rowOf(name: string): VariableType | null {
    const columns = rowTypeColumns(this.catalog, name)
    if (columns)
      return { kind: 'row', name, fields: columns.map((c) => ({ name: c.name, type: c.type })) }
    const { schema, name: bare } = splitQualifiedName(name)
    const base = schema === undefined ? null : this.catalog.resolveDomainBaseTypeName(schema, bare)
    if (base === null || base === name) return null
    const row = this.rowOf(base)
    return row?.kind === 'row' ? { ...row, name } : null
  }

  private under(text: string, searchPath: readonly string[]): VariableType {
    const reference = printedTypeReference(text, searchPath, this.holds)
    if (!reference) return UNKNOWN_TYPE
    const aliases = this.snapshot.builtinTypeNameAliases ?? {}
    const bare =
      reference.schema === 'pg_catalog'
        ? (aliases[reference.name] ?? reference.name)
        : `${quotedIdentifier(reference.schema)}.${quotedIdentifier(reference.name)}`
    const name = reference.array ? `${bare}[]` : bare
    if (
      /^(any|anyelement|anyarray|anynonarray|anyenum|anyrange|anymultirange|anycompatible.*)$/u.test(
        bare,
      )
    )
      return UNKNOWN_TYPE
    const row = reference.array ? null : this.rowOf(name)
    if (row) return row
    const limit = /\(\s*(\d+)\s*\)/u.exec(text)
    return { kind: 'scalar', name, limit: limit ? Number(limit[1]) : null }
  }

  private relationRow(parts: readonly string[]): VariableType {
    const table = this.catalog.resolveTable(parts.at(-2), parts.at(-1) ?? '')
    const row =
      table && this.rowOf(`${quotedIdentifier(table.schema)}.${quotedIdentifier(table.name)}`)
    return row ?? RECORD
  }

  private columnType(parts: readonly string[]): VariableType {
    if (parts.length < 2) return UNKNOWN_TYPE
    const table = this.catalog.resolveTable(parts.at(-3), parts.at(-2)!)
    const type =
      table && this.catalog.resolveColumnTypeName(table.schema, table.name, parts.at(-1)!)
    return type ? this.printed(type) : UNKNOWN_TYPE
  }

  /** How the values of a type are written, or null where two texts can be one value. */
  literalKind(name: string | null, limit: number | null = null): LiteralKind | null {
    if (name === null) return null
    const { schema, name: bare } = splitQualifiedName(name)
    if (schema !== undefined) {
      const labels = this.snapshot.enums.find((e) => e.schema === schema && e.name === bare)
      if (labels) return { kind: 'enum', labels: labels.values }
      const base = this.catalog.resolveDomainBaseTypeName(schema, bare)
      if (base === null || base === name) return null
      const written = /^(.*?)\s*\((\d+)\)$/u.exec(base)
      return this.literalKind(written?.[1] ?? base, written ? Number(written[2]) : null)
    }
    if (name === 'text' || name === 'character varying') return { kind: 'text', limit }
    if (name === 'boolean') return { kind: 'boolean' }
    return INTEGERS.has(name) ? { kind: 'integer' } : null
  }

  /**
   * The literals a value has in a type it is put in, or null where the type may refuse one or
   * change it.
   */
  fitted(literals: readonly string[], type: VariableType): readonly string[] | null {
    if (type.kind !== 'scalar') return null
    const kind = this.literalKind(type.name, type.limit)
    if (!kind) return null
    const fits = (text: string): boolean => {
      switch (kind.kind) {
        case 'text':
          return kind.limit === null || [...text].length <= kind.limit
        case 'enum':
          return kind.labels.includes(text)
        case 'integer':
          return /^(0|-?[1-9]\d{0,17})$/u.test(text)
        case 'boolean':
          return text === 'true' || text === 'false'
      }
    }
    return literals.every(fits) ? literals : null
  }

  /** A value of the type, as SQL writes it in a comparison with a column of the type. */
  readonly literal = (text: string, type: string | null): string => {
    const kind = this.literalKind(type)?.kind
    return kind === 'integer' || kind === 'boolean' ? text : `'${text.replaceAll("'", "''")}'`
  }
}

function nameParts(text: string): readonly string[] {
  const names = parsedTypeName(text)?.names
  return names ?? text.split('.').map((part) => part.trim().replaceAll('"', ''))
}

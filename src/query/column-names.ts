// PostgreSQL's naming of an output column the query leaves unnamed, ported from FigureColname and
// FigureColnameInternal in the parser's target-list code (REL_18_6). Like the original, it reads
// the untransformed tree, except that a scalar subquery's column is named by naming the
// subquery's own first column, which PostgreSQL reads from the subquery it has already analysed.
// Where that column is a star, only analysis knows the column it expands to, and the name is
// empty: unknown, rather than guessed.

const unnamed = '?column?'

export function figureColumnName(node: unknown): string {
  return figure(node)?.name ?? unnamed
}

type Figured = { name: string; strength: 1 | 2 }

const strval = (node: unknown): string | null => {
  const string = (node as { String?: { sval?: string } } | undefined)?.String
  return string ? (string.sval ?? '') : null
}

const lastStrval = (nodes: unknown): string | null => {
  let name: string | null = null
  for (const item of Array.isArray(nodes) ? nodes : []) {
    const value = strval(item)
    if (value !== null) name = value
  }
  return name
}

const named = (name: string): Figured => ({ name, strength: 2 })

const sqlValueFunctionNames: Readonly<Record<string, string>> = {
  SVFOP_CURRENT_DATE: 'current_date',
  SVFOP_CURRENT_TIME: 'current_time',
  SVFOP_CURRENT_TIME_N: 'current_time',
  SVFOP_CURRENT_TIMESTAMP: 'current_timestamp',
  SVFOP_CURRENT_TIMESTAMP_N: 'current_timestamp',
  SVFOP_LOCALTIME: 'localtime',
  SVFOP_LOCALTIME_N: 'localtime',
  SVFOP_LOCALTIMESTAMP: 'localtimestamp',
  SVFOP_LOCALTIMESTAMP_N: 'localtimestamp',
  SVFOP_CURRENT_ROLE: 'current_role',
  SVFOP_CURRENT_USER: 'current_user',
  SVFOP_USER: 'user',
  SVFOP_SESSION_USER: 'session_user',
  SVFOP_CURRENT_CATALOG: 'current_catalog',
  SVFOP_CURRENT_SCHEMA: 'current_schema',
}

const xmlExprNames: Readonly<Record<string, string>> = {
  IS_XMLCONCAT: 'xmlconcat',
  IS_XMLELEMENT: 'xmlelement',
  IS_XMLFOREST: 'xmlforest',
  IS_XMLPARSE: 'xmlparse',
  IS_XMLPI: 'xmlpi',
  IS_XMLROOT: 'xmlroot',
  IS_XMLSERIALIZE: 'xmlserialize',
}

const jsonFuncExprNames: Readonly<Record<string, string>> = {
  JSON_EXISTS_OP: 'json_exists',
  JSON_QUERY_OP: 'json_query',
  JSON_VALUE_OP: 'json_value',
}

// The name PostgreSQL gives a subquery's first column: its alias, or its own figured name. A set
// operation takes its columns' names from its leftmost branch.
const firstColumnName = (select: unknown): string | null => {
  let statement = (select as { SelectStmt?: Record<string, unknown> } | undefined)?.SelectStmt
  while (statement && (statement['op'] ?? 'SETOP_NONE') !== 'SETOP_NONE')
    statement = (statement['larg'] as Record<string, unknown> | undefined) ?? undefined
  const targets = statement?.['targetList']
  const first = Array.isArray(targets)
    ? (targets[0] as { ResTarget?: { name?: string; val?: unknown } } | undefined)?.ResTarget
    : undefined
  if (!first) return null
  if (first.name !== undefined) return first.name
  const star = (first.val as { ColumnRef?: { fields?: unknown[] } } | undefined)?.ColumnRef?.fields
  if (star?.some((field) => (field as { A_Star?: unknown }).A_Star !== undefined)) return ''
  return figureColumnName(first.val)
}

const figure = (node: unknown): Figured | null => {
  if (!node || typeof node !== 'object') return null
  const tagged = node as Record<string, Record<string, unknown> | undefined>
  const [tag] = Object.keys(tagged)
  const fields = tag ? tagged[tag] : undefined
  if (!tag || !fields) return null
  switch (tag) {
    case 'ColumnRef': {
      const name = lastStrval(fields['fields'])
      return name === null ? null : named(name)
    }
    case 'A_Indirection': {
      const name = lastStrval(fields['indirection'])
      return name === null ? figure(fields['arg']) : named(name)
    }
    case 'FuncCall': {
      const name = lastStrval(fields['funcname'])
      return name === null ? null : named(name)
    }
    case 'A_Expr':
      return fields['kind'] === 'AEXPR_NULLIF' ? named('nullif') : null
    case 'TypeCast': {
      const inner = figure(fields['arg'])
      if (inner && inner.strength > 1) return inner
      const name = lastStrval((fields['typeName'] as { names?: unknown } | undefined)?.names)
      return name === null ? inner : { name, strength: 1 }
    }
    case 'CollateClause':
      return figure(fields['arg'])
    case 'GroupingFunc':
      return named('grouping')
    case 'MergeSupportFunc':
      return named('merge_action')
    case 'SubLink':
      switch (fields['subLinkType']) {
        case 'EXISTS_SUBLINK':
          return named('exists')
        case 'ARRAY_SUBLINK':
          return named('array')
        case 'EXPR_SUBLINK': {
          const name = firstColumnName(fields['subselect'])
          return name === null ? null : named(name)
        }
        default:
          return null
      }
    case 'CaseExpr': {
      const inner = figure(fields['defresult'])
      return inner && inner.strength > 1 ? inner : { name: 'case', strength: 1 }
    }
    case 'A_ArrayExpr':
      return named('array')
    case 'RowExpr':
      return named('row')
    case 'CoalesceExpr':
      return named('coalesce')
    case 'MinMaxExpr':
      return fields['op'] === 'IS_GREATEST'
        ? named('greatest')
        : fields['op'] === 'IS_LEAST'
          ? named('least')
          : null
    case 'SQLValueFunction': {
      const name = sqlValueFunctionNames[String(fields['op'])]
      return name === undefined ? null : named(name)
    }
    case 'XmlExpr': {
      const name = xmlExprNames[String(fields['op'])]
      return name === undefined ? null : named(name)
    }
    case 'XmlSerialize':
      return named('xmlserialize')
    case 'JsonParseExpr':
      return named('json')
    case 'JsonScalarExpr':
      return named('json_scalar')
    case 'JsonSerializeExpr':
      return named('json_serialize')
    case 'JsonObjectConstructor':
      return named('json_object')
    case 'JsonArrayConstructor':
    case 'JsonArrayQueryConstructor':
      return named('json_array')
    case 'JsonObjectAgg':
      return named('json_objectagg')
    case 'JsonArrayAgg':
      return named('json_arrayagg')
    case 'JsonFuncExpr': {
      const name = jsonFuncExprNames[String(fields['op'])]
      return name === undefined ? null : named(name)
    }
    default:
      return null
  }
}

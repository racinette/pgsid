// The constructs an expression is written with that no catalog row describes, each with the types
// its operands have. `T`, `T[]` and the other names of a type over T stand for the types over
// whatever type the construct is applied to; `any` operands are independent of each other.
export type Construct = {
  readonly kind: string
  readonly operands: readonly string[]
  // `spelled` names the type over T that a pattern stands for.
  readonly sql: (operands: readonly string[], spelled: (pattern: string) => string) => string
}

const construct = (
  kind: string,
  operands: readonly string[],
  sql: (...operands: string[]) => string,
): Construct => ({ kind, operands, sql: (given) => sql(...given) })

const infix = (kind: string, operands: readonly string[], word: string): Construct =>
  construct(kind, operands, (a, b) => `(${a}) ${word} (${b})`)
const suffix = (kind: string, operand: string, words: string): Construct =>
  construct(kind, [operand], (a) => `(${a}) ${words}`)
const nullary = (sql: string): Construct => construct('session value', [], () => sql)

export const constructs: readonly Construct[] = [
  construct('CASE', ['bool', 'T', 'T'], (c, a, b) => `CASE WHEN ${c} THEN ${a} ELSE ${b} END`),
  construct('CASE without ELSE', ['bool', 'T'], (c, a) => `CASE WHEN ${c} THEN ${a} END`),
  construct(
    'simple CASE',
    ['T', 'T'],
    (a, b) => `CASE ${a} WHEN ${b} THEN 'same' ELSE 'other' END`,
  ),
  construct('COALESCE', ['T', 'T'], (a, b) => `COALESCE(${a},${b})`),
  construct('NULLIF', ['T', 'T'], (a, b) => `NULLIF(${a},${b})`),
  construct('GREATEST', ['T', 'T'], (a, b) => `GREATEST(${a},${b})`),
  construct('LEAST', ['T', 'T'], (a, b) => `LEAST(${a},${b})`),
  construct('IN', ['T', 'T', 'T'], (a, b, c) => `(${a}) IN (${b},${c})`),
  construct('NOT IN', ['T', 'T', 'T'], (a, b, c) => `(${a}) NOT IN (${b},${c})`),
  construct('= ANY', ['T', 'T[]'], (a, b) => `(${a}) = ANY (${b})`),
  construct('<> ALL', ['T', 'T[]'], (a, b) => `(${a}) <> ALL (${b})`),
  construct('< ANY', ['T', 'T[]'], (a, b) => `(${a}) < ANY (${b})`),
  construct('BETWEEN', ['T', 'T', 'T'], (a, b, c) => `(${a}) BETWEEN (${b}) AND (${c})`),
  construct('NOT BETWEEN', ['T', 'T', 'T'], (a, b, c) => `(${a}) NOT BETWEEN (${b}) AND (${c})`),
  construct(
    'BETWEEN SYMMETRIC',
    ['T', 'T', 'T'],
    (a, b, c) => `(${a}) BETWEEN SYMMETRIC (${b}) AND (${c})`,
  ),
  construct(
    'NOT BETWEEN SYMMETRIC',
    ['T', 'T', 'T'],
    (a, b, c) => `(${a}) NOT BETWEEN SYMMETRIC (${b}) AND (${c})`,
  ),
  suffix('IS NULL', 'T', 'IS NULL'),
  suffix('IS NOT NULL', 'T', 'IS NOT NULL'),
  infix('IS DISTINCT FROM', ['T', 'T'], 'IS DISTINCT FROM'),
  infix('IS NOT DISTINCT FROM', ['T', 'T'], 'IS NOT DISTINCT FROM'),
  suffix('IS TRUE', 'bool', 'IS TRUE'),
  suffix('IS NOT TRUE', 'bool', 'IS NOT TRUE'),
  suffix('IS FALSE', 'bool', 'IS FALSE'),
  suffix('IS NOT FALSE', 'bool', 'IS NOT FALSE'),
  suffix('IS UNKNOWN', 'bool', 'IS UNKNOWN'),
  suffix('IS NOT UNKNOWN', 'bool', 'IS NOT UNKNOWN'),
  infix('AND', ['bool', 'bool'], 'AND'),
  infix('OR', ['bool', 'bool'], 'OR'),
  construct('NOT', ['bool'], (a) => `NOT (${a})`),
  construct('ARRAY[]', ['T', 'T'], (a, b) => `ARRAY[${a},${b}]`),
  construct('ARRAY[] of arrays', ['T[]', 'T[]'], (a, b) => `ARRAY[${a},${b}]`),
  construct('ROW()', ['any', 'any'], (a, b) => `ROW(${a},${b})`),
  {
    kind: 'row cast',
    operands: ['T', 'text'],
    sql: ([a, b], spelled) => `ROW(${a},${b})::${spelled('composite(T)')}`,
  },
  {
    kind: 'row cast to a field with a length',
    operands: ['T', 'text'],
    sql: ([a, b], spelled) => `ROW(${a},${b})::${spelled('composite(sized(T))')}`,
  },
  construct('ROW(.*)', ['composite(T)'], (a) => `ROW((${a}).*)`),
  construct('row comparison', ['T', 'any'], (a, b) => `ROW(${a},${b}) < ROW(${a},${b})`),
  construct('row equality', ['T', 'T'], (a, b) => `ROW(${a},1) = ROW(${b},1)`),
  construct('implicit row equality', ['T', 'T'], (a, b) => `(${a},${b}) = (${b},${a})`),
  construct('row order', ['T', 'T', 'int4'], (a, b, c) => `ROW(${a},1) <= ROW(${b},${c})`),
  construct('row IS NULL', ['any', 'any'], (a, b) => `ROW(${a},${b}) IS NULL`),
  construct('row IS NOT NULL', ['any', 'any'], (a, b) => `ROW(${a},${b}) IS NOT NULL`),
  construct('row IS DISTINCT', ['T', 'T'], (a, b) => `ROW(${a},1) IS DISTINCT FROM ROW(${b},1)`),
  construct('field', ['composite(T)'], (a) => `(${a}).f`),
  construct('subscript', ['T[]', 'int4'], (a, i) => `(${a})[${i}]`),
  construct('two subscripts', ['T[]', 'int4', 'int4'], (a, i, j) => `(${a})[${i}][${j}]`),
  construct('slice', ['T[]', 'int4', 'int4'], (a, i, j) => `(${a})[${i}:${j}]`),
  construct('slice from', ['T[]', 'int4'], (a, i) => `(${a})[${i}:]`),
  construct('slice to', ['T[]', 'int4'], (a, i) => `(${a})[:${i}]`),
  construct('jsonb subscript', ['jsonb', 'text'], (a, i) => `(${a})[${i}]`),
  construct('COLLATE', ['T'], (a) => `(${a}) COLLATE "C"`),
  infix('LIKE', ['T', 'text'], 'LIKE'),
  infix('NOT LIKE', ['T', 'text'], 'NOT LIKE'),
  infix('ILIKE', ['T', 'text'], 'ILIKE'),
  infix('NOT ILIKE', ['T', 'text'], 'NOT ILIKE'),
  construct('LIKE ESCAPE', ['text', 'text'], (a, b) => `(${a}) LIKE (${b}) ESCAPE '_'`),
  infix('SIMILAR TO', ['text', 'text'], 'SIMILAR TO'),
  construct('LIKE ANY', ['text', 'text[]'], (a, b) => `(${a}) LIKE ANY (${b})`),
  construct('EXTRACT epoch', ['T'], (a) => `EXTRACT(epoch FROM ${a})`),
  construct('EXTRACT day', ['T'], (a) => `EXTRACT(day FROM ${a})`),
  construct('EXTRACT hour', ['T'], (a) => `EXTRACT(hour FROM ${a})`),
  construct('POSITION', ['T', 'T'], (a, b) => `POSITION((${a}) IN (${b}))`),
  construct('SUBSTRING', ['T', 'int4', 'int4'], (a, b, c) => `SUBSTRING(${a} FROM ${b} FOR ${c})`),
  construct('SUBSTRING from', ['T', 'int4'], (a, b) => `SUBSTRING(${a} FROM ${b})`),
  construct(
    'SUBSTRING SIMILAR',
    ['text', 'text'],
    (a, b) => `SUBSTRING(${a} SIMILAR ${b} ESCAPE '#')`,
  ),
  construct('OVERLAY', ['T', 'T', 'int4'], (a, b, c) => `OVERLAY(${a} PLACING ${b} FROM ${c})`),
  construct('TRIM', ['T', 'T'], (a, b) => `TRIM(BOTH ${a} FROM ${b})`),
  construct('AT TIME ZONE', ['T', 'text'], (a, b) => `(${a}) AT TIME ZONE (${b})`),
  construct('AT LOCAL', ['T'], (a) => `(${a}) AT LOCAL`),
  construct('OVERLAPS', ['T', 'T', 'T'], (a, b, c) => `(${a},${b}) OVERLAPS (${b},${c})`),
  construct('COLLATION FOR', ['T'], (a) => `COLLATION FOR (${a})`),
  construct('NORMALIZE', ['text'], (a) => `NORMALIZE(${a},NFD)`),
  suffix('IS NORMALIZED', 'text', 'IS NFC NORMALIZED'),
  construct(
    'named arguments',
    ['int4', 'int4'],
    (a, b) => `make_interval(days => ${a}, hours => ${b})`,
  ),
  construct('VARIADIC', ['T[]'], (a) => `concat_ws('-', VARIADIC ${a})`),
  ...[
    'CURRENT_DATE',
    'CURRENT_TIME',
    'CURRENT_TIME(2)',
    'CURRENT_TIMESTAMP',
    'CURRENT_TIMESTAMP(2)',
    'LOCALTIME',
    'LOCALTIME(2)',
    'LOCALTIMESTAMP',
    'LOCALTIMESTAMP(2)',
    'CURRENT_ROLE',
    'CURRENT_USER',
    'USER',
    'SESSION_USER',
    'CURRENT_CATALOG',
    'CURRENT_SCHEMA',
  ].map(nullary),
  construct('XMLCONCAT', ['xml', 'xml'], (a, b) => `XMLCONCAT(${a},${b})`),
  construct(
    'XMLELEMENT',
    ['T', 'any'],
    (a, b) => `XMLELEMENT(NAME e, XMLATTRIBUTES(${a} AS x), ${b})`,
  ),
  construct('XMLFOREST', ['T'], (a) => `XMLFOREST(${a} AS x)`),
  construct('XMLPARSE content', ['text'], (a) => `XMLPARSE(CONTENT ${a})`),
  construct('XMLPARSE document', ['text'], (a) => `XMLPARSE(DOCUMENT ${a})`),
  construct('XMLPI', ['text'], (a) => `XMLPI(NAME p, ${a})`),
  construct('XMLROOT', ['xml', 'text'], (a, b) => `XMLROOT(${a}, VERSION ${b})`),
  suffix('IS DOCUMENT', 'xml', 'IS DOCUMENT'),
  construct('XMLSERIALIZE', ['xml'], (a) => `XMLSERIALIZE(CONTENT ${a} AS text)`),
  construct('XMLSERIALIZE document', ['xml'], (a) => `XMLSERIALIZE(DOCUMENT ${a} AS varchar)`),
  suffix('IS JSON', 'T', 'IS JSON'),
  suffix('IS JSON OBJECT', 'T', 'IS JSON OBJECT WITH UNIQUE KEYS'),
  suffix('IS JSON ARRAY', 'T', 'IS JSON ARRAY'),
  suffix('IS JSON SCALAR', 'T', 'IS JSON SCALAR'),
  construct('JSON_OBJECT', ['text', 'T'], (a, b) => `JSON_OBJECT((${a}) VALUE ${b})`),
  construct('JSON_ARRAY', ['T', 'any'], (a, b) => `JSON_ARRAY(${a},${b} NULL ON NULL)`),
  construct('JSON()', ['text'], (a) => `JSON(${a})`),
  construct('JSON_SCALAR', ['T'], (a) => `JSON_SCALAR(${a})`),
  construct('JSON_SERIALIZE', ['T'], (a) => `JSON_SERIALIZE(${a})`),
  construct('JSON_EXISTS', ['jsonb', 'jsonpath'], (a, b) => `JSON_EXISTS(${a}, ${b})`),
  construct('JSON_VALUE', ['jsonb', 'T'], (a, b) => `JSON_VALUE(${a}, '$.a' PASSING ${b} AS x)`),
  construct('JSON_QUERY', ['jsonb', 'jsonpath'], (a, b) => `JSON_QUERY(${a}, ${b})`),
  construct(
    'JSON_QUERY WITH WRAPPER',
    ['jsonb', 'jsonpath'],
    (a, b) => `JSON_QUERY(${a}, ${b} WITH CONDITIONAL WRAPPER EMPTY ARRAY ON ERROR)`,
  ),
]

// What the parser makes only of something the server refuses in a CHECK, one for each such node.
// `statement` is where the parser makes the node, for one it makes in no expression by itself.
// That the parser makes it there and the server refuses it is asked every time.
export const refusedExpressions: Readonly<
  Record<string, { readonly expression: string; readonly statement?: string }>
> = {
  SubLink: { expression: '(SELECT 1) = 1' },
  ParamRef: { expression: '$1 = 1' },
  GroupingFunc: { expression: 'GROUPING(x) = 1' },
  MergeSupportFunc: { expression: "merge_action() = 'INSERT'" },
  SetToDefault: { expression: 'ROW(DEFAULT) IS NULL' },
  CurrentOfExpr: {
    expression: 'CURRENT OF c',
    statement: 'DELETE FROM refused WHERE CURRENT OF c',
  },
  MultiAssignRef: {
    expression: '(x, y) = (SELECT 1, 2)',
    statement: 'UPDATE refused SET (x, y) = (SELECT 1, 2)',
  },
  JsonArrayQueryConstructor: { expression: 'JSON_ARRAY(SELECT 1) IS NULL' },
  JsonArrayAgg: { expression: 'JSON_ARRAYAGG(x) IS NULL' },
  JsonObjectAgg: { expression: 'JSON_OBJECTAGG(x VALUE y) IS NULL' },
  SortBy: { expression: 'array_agg(x ORDER BY y) IS NULL' },
}

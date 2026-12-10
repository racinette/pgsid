import { astNodes } from './ast.mjs'

const CONSTRUCTOR_FILE = 'crates/check-evaluator/src/values.rs'

const isU32Type = (type) =>
  type?.kind === 'path' &&
  Array.isArray(type.segments) &&
  type.segments.length === 1 &&
  type.segments[0] === 'u32'

const isNonZeroIntegerLiteral = (value) =>
  value?.kind === 'integer' && typeof value.digits === 'string' && BigInt(value.digits) !== 0n

const directParameterIndex = (expr, parameterNames) => {
  if (expr?.kind !== 'path' || !Array.isArray(expr.segments) || expr.segments.length !== 1)
    return null
  const index = parameterNames.indexOf(expr.segments[0])
  return index >= 0 ? index : null
}

const isNamedSqlErrorConstant = (expr, namedCodes) =>
  expr?.kind === 'path' &&
  Array.isArray(expr.segments) &&
  expr.segments.length > 0 &&
  namedCodes.has(expr.segments[expr.segments.length - 1])

const relativeCratePath = (sourceFile) =>
  typeof sourceFile === 'string' ? sourceFile.replace(/^crates\//, '') : 'check-sources.json'

const describeExpr = (expr) => {
  if (!expr || typeof expr !== 'object') return 'missing expression'
  if (expr.kind === 'path') return expr.segments.join('::')
  if (expr.kind === 'integer') return expr.digits
  if (expr.kind === 'field') return `${describeExpr(expr.base)}.${expr.member}`
  if (expr.kind === 'call') return `${describeExpr(expr.callee)}(...)`
  return expr.kind
}

// Rejects any SQL error made with a code that is not a fixed, named, non-zero u32 constant
// written at the raising site (with thin constructor wrappers in values.rs forwarding their
// state parameter to SqlError).
export function sqlErrorCodeIssues(document) {
  const items = Array.isArray(document?.items) ? document.items : []
  const namedCodes = new Set()
  const functions = new Map()

  for (const item of items) {
    if (item.kind === 'constant') {
      if (isU32Type(item.type) && isNonZeroIntegerLiteral(item.value)) namedCodes.add(item.name)
    } else if (item.kind === 'function') {
      functions.set(item.name, item)
    }
  }

  // Track which parameters of which functions flow directly to SqlError.state.
  const stateParams = new Map()
  const addStateParam = (fnName, index) => {
    let indices = stateParams.get(fnName)
    if (!indices) {
      indices = new Set()
      stateParams.set(fnName, indices)
    }
    if (indices.has(index)) return false
    indices.add(index)
    return true
  }

  // Pass 1: direct SqlError { state: ... } struct literals.
  const issues = []
  for (const fn of functions.values()) {
    const paramNames = (fn.parameters ?? []).map((p) => p.name)
    const allowParam = fn.sourceFile === CONSTRUCTOR_FILE
    for (const { node, type } of astNodes(fn.body)) {
      if (type || node.kind !== 'struct-literal') continue
      if (node.path?.[node.path.length - 1] !== 'SqlError') continue
      const stateField = node.fields?.find((f) => f.name === 'state')
      const stateExpr = stateField?.value
      const paramIndex = directParameterIndex(stateExpr, paramNames)
      if (paramIndex !== null) {
        addStateParam(fn.name, paramIndex)
        if (!allowParam) {
          issues.push({
            code: 'non_fixed_sql_error_code',
            message: `SqlError in ${fn.name} takes its code from parameter ${paramNames[paramIndex]} instead of a fixed, named u32 constant`,
            path: relativeCratePath(fn.sourceFile),
            ...(node.line !== undefined && { line: node.line, column: node.column }),
          })
        }
        continue
      }
      if (!isNamedSqlErrorConstant(stateExpr, namedCodes)) {
        issues.push({
          code: 'non_fixed_sql_error_code',
          message: `SqlError in ${fn.name} uses ${describeExpr(stateExpr)} instead of a fixed, named non-zero u32 constant`,
          path: relativeCratePath(fn.sourceFile),
          ...(node.line !== undefined && { line: node.line, column: node.column }),
        })
      }
    }
  }

  // Pass 2: fixed-point propagation through helper calls that forward a parameter into a state param.
  let changed = true
  while (changed) {
    changed = false
    for (const fn of functions.values()) {
      const paramNames = (fn.parameters ?? []).map((p) => p.name)
      for (const { node, type } of astNodes(fn.body)) {
        if (type || node.kind !== 'call' || node.callee?.kind !== 'path') continue
        const calleeName = node.callee.segments?.[node.callee.segments.length - 1]
        const calleeIndices = stateParams.get(calleeName)
        if (!calleeIndices) continue
        for (const index of calleeIndices) {
          const arg = node.arguments?.[index]
          const paramIndex = directParameterIndex(arg, paramNames)
          if (paramIndex !== null && addStateParam(fn.name, paramIndex)) changed = true
        }
      }
    }
  }

  // Pass 3: every call site to any state-taking function must supply a fixed, named non-zero u32
  // constant (or, only inside values.rs constructors, forward its own parameter).
  for (const fn of functions.values()) {
    const paramNames = (fn.parameters ?? []).map((p) => p.name)
    const allowParam = fn.sourceFile === CONSTRUCTOR_FILE
    for (const { node, type } of astNodes(fn.body)) {
      if (type || node.kind !== 'call' || node.callee?.kind !== 'path') continue
      const calleeName = node.callee.segments?.[node.callee.segments.length - 1]
      const calleeIndices = stateParams.get(calleeName)
      if (!calleeIndices) continue
      for (const index of calleeIndices) {
        const arg = node.arguments?.[index]
        if (isNamedSqlErrorConstant(arg, namedCodes)) continue
        const paramIndex = directParameterIndex(arg, paramNames)
        if (paramIndex !== null && allowParam) continue
        issues.push({
          code: 'non_fixed_sql_error_code',
          message:
            paramIndex !== null
              ? `${fn.name} passes parameter ${paramNames[paramIndex]} as SQL error code to ${calleeName}; write a fixed, named u32 constant at the raising site`
              : `${fn.name} passes ${describeExpr(arg)} as SQL error code to ${calleeName} instead of a fixed, named non-zero u32 constant`,
          path: relativeCratePath(fn.sourceFile),
          ...(node.line !== undefined && { line: node.line, column: node.column }),
        })
      }
    }
  }

  return issues
}

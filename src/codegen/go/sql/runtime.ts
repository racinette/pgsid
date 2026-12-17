// The SQL value types generated CHECK input readers share, each with what it names.
const declarations: Record<string, { dependencies: readonly string[]; source: string }> = {
  sqlText: {
    dependencies: [],
    source: 'type sqlText struct {\n\tValue string\n\tValid bool\n\tError string\n}\n',
  },
  sqlInteger: {
    dependencies: [],
    source: 'type sqlInteger struct {\n\tValue int64\n\tValid bool\n\tError string\n}\n',
  },
  sqlBoolean: {
    dependencies: [],
    source: 'type sqlBoolean struct {\n\tValue bool\n\tValid bool\n\tError string\n}\n',
  },
  sqlFloat: {
    dependencies: [],
    source: 'type sqlFloat struct {\n\tValue float64\n\tValid bool\n\tError string\n}\n',
  },
  evalValue: {
    dependencies: [],
    source: 'type evalValue[T any] struct {\n\tCertain bool\n\tValue   T\n}\n',
  },
}

export function goSqlRuntime(required: readonly string[], packageName = 'pgsidsql'): string {
  const included = new Set<string>()
  const output: string[] = []
  const include = (name: string) => {
    if (included.has(name)) return
    const declaration = declarations[name]
    if (!Object.hasOwn(declarations, name) || !declaration)
      throw new Error(`Missing Go SQL helper: ${name}`)
    included.add(name)
    for (const dependency of declaration.dependencies) include(dependency)
    output.push(declaration.source)
  }
  for (const name of required) include(name)
  return `package ${packageName}\n${output.join('\n')}`
}

const helpers: Record<string, { dependencies: readonly string[]; source: string }> = {
  checkInputNullness: {
    dependencies: ['checkNullRaw'],
    source: `func checkInputNullness[T any](field checkOptional[T]) evalValue[sqlBoolean] {
  if !field.set { return evalValue[sqlBoolean]{} }
  return evalValue[sqlBoolean]{Certain: true, Value: sqlBoolean{Value: field.null || checkNullRaw(any(field.value)), Valid: true}}
}`,
  },
  checkNullRaw: {
    dependencies: [],
    source: `func checkNullRaw(raw any) bool {
  if raw == nil { return true }
  value := reflect.ValueOf(raw)
  for value.Kind() == reflect.Pointer || value.Kind() == reflect.Interface {
    if value.IsNil() { return true }
    if nullable, ok := value.Interface().(interface { SQLValid() bool }); ok {
      return !nullable.SQLValid()
    }
    value = value.Elem()
  }
  if nullable, ok := value.Interface().(interface { SQLValid() bool }); ok {
    return !nullable.SQLValid()
  }
  switch value.Kind() {
  case reflect.Slice, reflect.Map:
    if nullable, ok := value.Interface().(interface{ IsNull() bool }); ok {
      return nullable.IsNull()
    }
    return value.IsNil()
  }
  return false
}`,
  },
  checkPrimitive: {
    dependencies: [],
    source: `func checkPrimitive(raw any) (any, bool) {
  if raw == nil { return nil, true }
  value := reflect.ValueOf(raw)
  for value.Kind() == reflect.Pointer {
    if value.IsNil() { return nil, true }
    value = value.Elem()
  }
  switch value.Kind() {
  case reflect.String: return value.String(), true
  case reflect.Bool: return value.Bool(), true
  case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64: return value.Int(), true
  case reflect.Float32, reflect.Float64: return value.Float(), true
  case reflect.Slice:
    if value.Type().Elem().Kind() == reflect.Uint8 { return value.Bytes(), true }
  }
  return nil, false
}`,
  },
  checkTextRaw: {
    dependencies: ['checkPrimitive'],
    source: `func checkTextRaw(raw any) (sqlText, bool) {
  switch value := raw.(type) {
  case nil: return sqlText{}, true
  case sqlText: return value, true
  case string: return sqlText{Value: value, Valid: true}, true
  case *string:
    if value == nil { return sqlText{}, true }
    return sqlText{Value: *value, Valid: true}, true
  case interface { SQLValid() bool; SQLValue() any }:
    if !value.SQLValid() { return sqlText{}, true }
    return checkTextRaw(value.SQLValue())
  }
  if primitive, ok := checkPrimitive(raw); ok {
    switch value := primitive.(type) {
    case nil: return sqlText{}, true
    case string: return sqlText{Value: value, Valid: true}, true
    }
  }
  return sqlText{}, false
}`,
  },
  checkTextKnown: {
    dependencies: ['checkTextRaw'],
    source: `func checkTextKnown[T any](field checkOptional[T]) bool {
  if !field.set { return false }
  if field.null { return true }
  _, known := checkTextRaw(any(field.value))
  return known
}`,
  },
  checkTextValue: {
    dependencies: ['checkTextRaw'],
    source: `func checkTextValue[T any](field checkOptional[T]) sqlText {
  value, _ := checkTextRaw(any(field.value))
  if field.null { return sqlText{} }
  return value
}`,
  },
  checkInputText: {
    dependencies: ['checkTextKnown', 'checkTextValue'],
    source: `func checkInputText[T any](field checkOptional[T]) evalValue[sqlText] {
  if !checkTextKnown(field) { return evalValue[sqlText]{} }
  return evalValue[sqlText]{Certain: true, Value: checkTextValue(field)}
}`,
  },
  checkIntegerRaw: {
    dependencies: ['checkPrimitive'],
    source: `func checkIntegerRaw(raw any) (sqlInteger, bool) {
  switch value := raw.(type) {
  case nil: return sqlInteger{}, true
  case sqlInteger: return value, true
  case int: return sqlInteger{Value: int64(value), Valid: true}, true
  case int16: return sqlInteger{Value: int64(value), Valid: true}, true
  case int32: return sqlInteger{Value: int64(value), Valid: true}, true
  case int64: return sqlInteger{Value: value, Valid: true}, true
  case *int:
    if value == nil { return sqlInteger{}, true }
    return checkIntegerRaw(*value)
  case *int16:
    if value == nil { return sqlInteger{}, true }
    return checkIntegerRaw(*value)
  case *int32:
    if value == nil { return sqlInteger{}, true }
    return checkIntegerRaw(*value)
  case *int64:
    if value == nil { return sqlInteger{}, true }
    return checkIntegerRaw(*value)
  case interface { SQLValid() bool; SQLValue() any }:
    if !value.SQLValid() { return sqlInteger{}, true }
    return checkIntegerRaw(value.SQLValue())
  }
  if primitive, ok := checkPrimitive(raw); ok {
    switch value := primitive.(type) {
    case nil: return sqlInteger{}, true
    case int64: return sqlInteger{Value: value, Valid: true}, true
    }
  }
  return sqlInteger{}, false
}`,
  },
  checkInputInteger: {
    dependencies: ['checkIntegerRaw'],
    source: `func checkInputInteger[T any](field checkOptional[T]) evalValue[sqlInteger] {
  if !field.set { return evalValue[sqlInteger]{} }
  if field.null { return evalValue[sqlInteger]{Certain: true} }
  value, known := checkIntegerRaw(any(field.value))
  return evalValue[sqlInteger]{Certain: known, Value: value}
}`,
  },
  checkBooleanRaw: {
    dependencies: ['checkPrimitive'],
    source: `func checkBooleanRaw(raw any) (sqlBoolean, bool) {
  switch value := raw.(type) {
  case nil: return sqlBoolean{}, true
  case sqlBoolean: return value, true
  case bool: return sqlBoolean{Value: value, Valid: true}, true
  case *bool:
    if value == nil { return sqlBoolean{}, true }
    return checkBooleanRaw(*value)
  case interface { SQLValid() bool; SQLValue() any }:
    if !value.SQLValid() { return sqlBoolean{}, true }
    return checkBooleanRaw(value.SQLValue())
  }
  if primitive, ok := checkPrimitive(raw); ok {
    switch value := primitive.(type) {
    case nil: return sqlBoolean{}, true
    case bool: return sqlBoolean{Value: value, Valid: true}, true
    }
  }
  return sqlBoolean{}, false
}`,
  },
  checkInputBoolean: {
    dependencies: ['checkBooleanRaw'],
    source: `func checkInputBoolean[T any](field checkOptional[T]) evalValue[sqlBoolean] {
  if !field.set { return evalValue[sqlBoolean]{} }
  if field.null { return evalValue[sqlBoolean]{Certain: true} }
  value, known := checkBooleanRaw(any(field.value))
  return evalValue[sqlBoolean]{Certain: known, Value: value}
}`,
  },
  checkFloatRaw: {
    dependencies: ['checkPrimitive'],
    source: `func checkFloatRaw(raw any) (sqlFloat, bool) {
  switch value := raw.(type) {
  case nil: return sqlFloat{}, true
  case sqlFloat: return value, true
  case float32: return sqlFloat{Value: float64(value), Valid: true}, true
  case float64: return sqlFloat{Value: value, Valid: true}, true
  case *float32:
    if value == nil { return sqlFloat{}, true }
    return checkFloatRaw(*value)
  case *float64:
    if value == nil { return sqlFloat{}, true }
    return checkFloatRaw(*value)
  case interface { SQLValid() bool; SQLValue() any }:
    if !value.SQLValid() { return sqlFloat{}, true }
    return checkFloatRaw(value.SQLValue())
  }
  if primitive, ok := checkPrimitive(raw); ok {
    switch value := primitive.(type) {
    case nil: return sqlFloat{}, true
    case float64: return sqlFloat{Value: value, Valid: true}, true
    }
  }
  return sqlFloat{}, false
}`,
  },
  checkInputFloat: {
    dependencies: ['checkFloatRaw'],
    source: `func checkInputFloat[T any](field checkOptional[T]) evalValue[sqlFloat] {
  if !field.set { return evalValue[sqlFloat]{} }
  if field.null { return evalValue[sqlFloat]{Certain: true} }
  value, known := checkFloatRaw(any(field.value))
  return evalValue[sqlFloat]{Certain: known, Value: value}
}`,
  },
}

// The functions a checks file may declare to read a public input.
export const goCheckInputHelperNames: readonly string[] = Object.keys(helpers)

export function goCheckInputSource(required: ReadonlySet<string>): {
  source: string
  reflect: boolean
  runtime: readonly string[]
} {
  const included = new Set<string>()
  const source: string[] = []
  const include = (name: string): void => {
    if (included.has(name)) return
    const helper = helpers[name]
    if (!helper) throw new Error(`Missing Go CHECK input helper: ${name}`)
    included.add(name)
    for (const dependency of helper.dependencies) include(dependency)
    source.push(helper.source)
  }
  for (const name of required) include(name)
  return {
    source: source.join('\n'),
    reflect: included.has('checkPrimitive') || included.has('checkNullRaw'),
    runtime: [
      ...([...included].some((name) => name.startsWith('checkInput')) ? ['evalValue'] : []),
      ...(included.has('checkTextRaw') ? ['sqlText'] : []),
      ...(included.has('checkIntegerRaw') ? ['sqlInteger'] : []),
      ...(included.has('checkBooleanRaw') || included.has('checkInputNullness')
        ? ['sqlBoolean']
        : []),
      ...(included.has('checkFloatRaw') ? ['sqlFloat'] : []),
    ],
  }
}

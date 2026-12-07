type Evaluations<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

// Check suites assert each check's result. An evaluation that ends at an input no driver sends is
// raised for the suite to report, as is any thrown defect.
export function evaluated<T>(result: Evaluations<T>): T {
  if (!result.ok) throw new Error(result.error.message, { cause: result.error })
  return result.value
}

const evaluates = (name: string): boolean => name.startsWith('evaluate') && name.endsWith('Checks')

// A generated checks module whose evaluating functions give the checks' results as `evaluated`
// does; every other export is the module's own.
export function evaluating<T>(module: T): T {
  return Object.fromEntries(
    Object.entries(module as Record<string, unknown>).map(([name, value]) => [
      name,
      evaluates(name) && typeof value === 'function'
        ? (...args: unknown[]) =>
            evaluated((value as (...args: unknown[]) => Evaluations<unknown>)(...args))
        : value,
    ]),
  ) as T
}

// What evaluating or validating checks gives for an input that holds a value its type allows but
// no driver sends.
export const malformedInput = (input: string) => ({
  ok: false,
  error: { kind: 'conversion', input, message: `CHECK input ${input} holds a malformed value` },
})

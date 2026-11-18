type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown }

// Codec suites check what generated queries send and read back. A failed result there is a failed
// round trip, so it is raised for the suite to report, as is any thrown defect.
export function succeeding(
  queries: Record<string, unknown>,
): Record<string, (...args: unknown[]) => Promise<unknown>> {
  return Object.fromEntries(
    Object.entries(queries)
      .filter((entry): entry is [string, (...args: unknown[]) => Promise<Outcome>] => {
        return typeof entry[1] === 'function'
      })
      .map(([name, query]) => [
        name,
        async (...args: unknown[]) => {
          const result = await query(...args)
          if (!result.ok) throw result.error
          return result.value
        },
      ]),
  )
}

// The suites build numerics only from texts PostgreSQL accepts, so a rejected text is a defect of
// the suite rather than an outcome it asserts.
export function acceptedNumeric<T>(
  numeric: (value: string) => { ok: true; value: T } | { ok: false; error: unknown },
): (value: string) => T {
  return (value) => {
    const result = numeric(value)
    if (!result.ok) throw result.error
    return result.value
  }
}

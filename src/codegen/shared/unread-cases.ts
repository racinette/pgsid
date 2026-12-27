import { unreadCasesMessage, type OutputCheckCases } from '../../query/check-cases.js'

export const unreadCasesCode = 'check-cases-unread'

/** What the types of a schema's tables leave out, a message for each set of columns. */
export function unreadCasesMessages(
  relations: Readonly<
    Record<string, { outputCases?: OutputCheckCases; writeCases?: OutputCheckCases }>
  >,
): string[] {
  return [
    ...new Set(
      Object.values(relations)
        .flatMap(({ outputCases, writeCases }) => [
          ...(outputCases?.unread ?? []),
          ...(writeCases?.unread ?? []),
        ])
        .map(unreadCasesMessage),
    ),
  ]
}

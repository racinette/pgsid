/** PostgreSQL's rule for the name of an extension, whose files are named after it. */
export const extensionNameProblem = (name: string): string | null =>
  name === '' || name.startsWith('-') || name.endsWith('-') || /--|[/\\\n]/u.test(name)
    ? 'An extension name cannot be empty, begin or end with "-", or hold "--", a slash or a line break'
    : null

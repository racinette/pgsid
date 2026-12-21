import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

// A template names an item through a substitution only where the words fixed around it are at
// least this long together: a shorter one says nothing of the name it builds.
const fixedLength = 5

/**
 * The Rust names the string literals of a tree's TypeScript files hold: a literal's identifiers,
 * and the names a template matches that substitutes a number into a word, as an item named by its
 * width is. With `built`, also the names a template matches that substitutes any word, as an item
 * named by the type it serves is, and the identifiers of the tree's Rust files, which generated
 * code carries as they are.
 */
export const literalNames = (
  directory: string,
  options: { built?: boolean } = {},
): { names: (name: string) => boolean } => {
  const words = new Set<string>()
  const templates: RegExp[] = []
  const identifiers = (text: string): void => {
    for (const word of text.split(/[^A-Za-z0-9_]+/u)) if (word) words.add(word)
  }
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) identifiers(node.text)
    else if (ts.isTemplateExpression(node)) {
      identifiers(node.head.text)
      node.templateSpans.forEach((span, index) => {
        identifiers(span.literal.text)
        const before = (index === 0 ? node.head : node.templateSpans[index - 1]!.literal).text
        const prefix = /\w+$/u.exec(before)?.[0]
        const suffix = /^\w*/u.exec(span.literal.text)![0]
        if (prefix) templates.push(new RegExp(`^${prefix}\\d+${suffix}$`, 'u'))
        if (options.built && (prefix ?? '').length + suffix.length >= fixedLength)
          templates.push(new RegExp(`^${prefix ?? ''}\\w+${suffix}$`, 'u'))
      })
    }
    ts.forEachChild(node, visit)
  }
  const walk = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && (options.built || entry.name !== 'assets')) walk(child)
      } else if (entry.name.endsWith('.ts'))
        visit(ts.createSourceFile(child, readFileSync(child, 'utf8'), ts.ScriptTarget.Latest))
      else if (options.built && entry.name.endsWith('.rs')) identifiers(readFileSync(child, 'utf8'))
    }
  }
  walk(directory)
  return { names: (name) => words.has(name) || templates.some((template) => template.test(name)) }
}

export interface EvaluatorItem {
  name: string
  kind: 'fn' | 'struct' | 'enum'
  visibility: 'private' | 'crate' | 'hidden' | 'public'
  file: string
  /** The identifiers of a function's parameters and result. */
  signature: string[]
}

/**
 * The top-level functions, structs and enums of the evaluator crate's sources, each with how it is
 * declared: `hidden` where `#[doc(hidden)]` stands on the line before a `pub` item.
 */
export const evaluatorItems = (directory: string): EvaluatorItem[] => {
  const items: EvaluatorItem[] = []
  const walk = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) walk(child)
      else if (entry.name.endsWith('.rs') && entry.name !== 'lib.rs') {
        const lines = readFileSync(child, 'utf8').split('\n')
        lines.forEach((line, index) => {
          const found = /^(pub(?:\(crate\))? )?(fn|struct|enum) (\w+)/u.exec(line)
          if (!found) return
          const kind = found[2] as EvaluatorItem['kind']
          const rest = lines.slice(index).join('\n')
          items.push({
            name: found[3]!,
            kind,
            visibility:
              found[1] === undefined
                ? 'private'
                : found[1] === 'pub(crate) '
                  ? 'crate'
                  : lines[index - 1] === '#[doc(hidden)]'
                    ? 'hidden'
                    : 'public',
            file: child,
            signature:
              kind === 'fn'
                ? rest
                    .slice(found[0].length, rest.indexOf('{'))
                    .split(/[^A-Za-z0-9_]+/u)
                    .filter(Boolean)
                : [],
          })
        })
      }
    }
  }
  walk(directory)
  return items
}

/**
 * The evaluator items generated code names from outside the crate, by the names the generator's
 * sources can build. A function whose parameters or result hold a private type is none: no code
 * outside its module can call it, whatever name a template matches. A struct is one where the
 * generator names it or a function generated code names takes or returns it.
 */
export const generatedItems = (
  items: readonly EvaluatorItem[],
  generator: { names: (name: string) => boolean },
): EvaluatorItem[] => {
  const sealed = new Set(
    items
      .filter((item) => item.kind !== 'fn' && item.visibility === 'private')
      .map((item) => item.name),
  )
  const functions = items.filter(
    (item) =>
      item.kind === 'fn' &&
      item.visibility !== 'private' &&
      generator.names(item.name) &&
      !item.signature.some((word) => sealed.has(word)),
  )
  const held = new Set(functions.flatMap((item) => item.signature))
  return [
    ...functions,
    ...items.filter(
      (item) =>
        item.kind === 'struct' &&
        item.visibility !== 'private' &&
        (generator.names(item.name) || held.has(item.name)),
    ),
  ]
}

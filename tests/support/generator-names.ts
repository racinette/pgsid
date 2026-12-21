import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

// A template names an item through a substitution only where the words fixed around it are at
// least this long together: a shorter one says nothing of the name it builds.
const fixedLength = 5

export interface GeneratorNames {
  /** Whether a literal holds the name or a template matches it. */
  names: (name: string) => boolean
  /**
   * Whether a literal holds the name or a template that substitutes a number matches it. A
   * template that substitutes any word is left out: it matches every name with its fixed words,
   * and the generator builds only some of them.
   */
  certain: (name: string) => boolean
}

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
): GeneratorNames => {
  const words = new Set<string>()
  const templates: RegExp[] = []
  // The templates that substitute any word, which match more names than the generator builds.
  const wide: RegExp[] = []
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
          wide.push(new RegExp(`^${prefix ?? ''}\\w+${suffix}$`, 'u'))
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
  const certain = (name: string): boolean =>
    words.has(name) || templates.some((template) => template.test(name))
  return {
    names: (name) => certain(name) || wide.some((template) => template.test(name)),
    certain,
  }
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

/**
 * Evaluator items a template that substitutes any word matches and no literal names, each read by
 * hand against the words the generator substitutes there: those it does build, and those the
 * template matches only by its fixed words.
 */
export interface ReviewedTemplateNames {
  built: readonly string[]
  coincidental: readonly string[]
}

/**
 * How the marking `#[doc(hidden)] pub` stands against what generated code names, both ways. An
 * item is one generated code names where a literal or a number's template gives its name, or a
 * word's template matches it and the review says the generator builds it. Every such item that
 * the crate alone would see must carry the marking, and no other item may: an item marked that no
 * generator emits is reported, since the compiler no longer tells that it is unused. A name only
 * a word's template matches must be in the review, and the review holds no other name.
 */
export const markingFaults = (
  items: readonly EvaluatorItem[],
  generator: GeneratorNames,
  reviewed: ReviewedTemplateNames,
): {
  emitted: EvaluatorItem[]
  faults: Record<
    | 'markedButNotNamedByGeneratedCode'
    | 'namedByGeneratedCodeButCrateVisible'
    | 'matchedByATemplateAloneAndNotReviewed'
    | 'reviewedButNotMatchedByATemplateAlone',
    string[]
  >
} => {
  const built = new Set(reviewed.built)
  const emitted = generatedItems(items, {
    names: (name) => generator.certain(name) || (built.has(name) && generator.names(name)),
  })
  const named = new Set(emitted)
  const matched = generatedItems(items, generator)
  // The names a word's template alone gives, among the items whose marking is in question.
  const uncertain = matched
    .filter(
      (item) => item.kind === 'fn' && item.visibility !== 'public' && !generator.certain(item.name),
    )
    .map((item) => item.name)
  const read = [...reviewed.built, ...reviewed.coincidental]
  return {
    emitted,
    faults: {
      markedButNotNamedByGeneratedCode: items
        .filter((item) => item.visibility === 'hidden' && !named.has(item))
        .map((item) => item.name),
      namedByGeneratedCodeButCrateVisible: emitted
        .filter((item) => item.visibility === 'crate')
        .map((item) => item.name),
      matchedByATemplateAloneAndNotReviewed: uncertain.filter((name) => !read.includes(name)),
      reviewedButNotMatchedByATemplateAlone: read.filter(
        (name, index) => !uncertain.includes(name) || read.indexOf(name) !== index,
      ),
    },
  }
}

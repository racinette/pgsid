// PostgreSQL's copyright notice, as its source distribution states it. Its license requires the
// notice and its three paragraphs in every copy of code derived from PostgreSQL.
export const postgresqlCopyright = `PostgreSQL Database Management System
(also known as Postgres, formerly known as Postgres95)

Portions Copyright (c) 1996-2026, PostgreSQL Global Development Group

Portions Copyright (c) 1994, The Regents of the University of California

Permission to use, copy, modify, and distribute this software and its
documentation for any purpose, without fee, and without a written agreement
is hereby granted, provided that the above copyright notice and this
paragraph and the following two paragraphs appear in all copies.

IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.

THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
`

// The notice as the block comment a file of TypeScript, Go or Rust begins with.
export const postgresqlNotice = [
  '/*',
  ...postgresqlCopyright
    .trimEnd()
    .split('\n')
    .map((line) => (line ? ` * ${line}` : ' *')),
  ' */',
].join('\n')

// The evaluator's modules, which port PostgreSQL's code. The translator's language runtime and the
// checks translated from a schema hold none of it.
export const postgresqlModules: ReadonlySet<string> = new Set([
  'regex_engine',
  'checkruntime',
  'pg_catalog',
])

// A source's leading comments, each with where it ends.
const leadingComments = (source: string): { text: string; end: number }[] =>
  [
    ...source
      .match(/^(?:\s*\/\*[\s\S]*?\*\/|\s*\/\/[^\n]*(?:\n|$))*/u)![0]
      .matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n[ \t]*\/\/[^\n]*)*/gu),
  ].map((match) => ({ text: match[0], end: match.index + match[0].length }))

// A comment's words, whatever its markers and line breaks.
const words = (comment: string): string =>
  comment
    .replace(/^\/\*|\*\/$/gu, '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:\/\/|\*(?!\/))?/u, ''))
    .join(' ')
    .split(/\s+/u)
    .filter(Boolean)
    .join(' ')

const postgresqlWords = words(postgresqlNotice)
const isPostgresql = (comment: string): boolean => words(comment) === postgresqlWords
const isNotice = (text: string): boolean => /copyright|SPDX-License-Identifier/iu.test(text)

/**
 * The notices a source's leading comments carry: whether one is PostgreSQL's, the others as the
 * comments that hold them, and where in the source the comments given to the notices end. The
 * leading comments are taken whole where another notice is among them, as one may run over several
 * comments; where PostgreSQL's is the only one, the comments after it stay with what they describe.
 */
export function sourceNotice(source: string): { postgresql: boolean; notice: string; end: number } {
  const comments = leadingComments(source)
  if (!comments.some((comment) => isNotice(comment.text)))
    return { postgresql: false, notice: '', end: 0 }
  const others = comments.filter((comment) => !isPostgresql(comment.text))
  const end = comments.at(-1)!.end
  if (others.length === comments.length)
    return { postgresql: false, notice: source.slice(0, end).trim(), end }
  const notice = others.map((comment) => comment.text).join('\n\n')
  return isNotice(notice)
    ? { postgresql: true, notice, end }
    : {
        postgresql: true,
        notice: '',
        end: comments.filter((comment) => isPostgresql(comment.text)).at(-1)!.end,
      }
}

/** The notices a file begins with, PostgreSQL's first where it holds code derived from it. */
export function fileNotices(postgresql: boolean, notices: Iterable<string>): string[] {
  return [...new Set([...(postgresql ? [postgresqlNotice] : []), ...notices])].filter(Boolean)
}

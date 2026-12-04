import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { expect, it } from 'vitest'
import {
  buildCheckEvaluation,
  checkEvaluationDirectory,
} from '../../scripts/build-check-evaluation.js'

const text = (name: string, content: string | Buffer): string =>
  (name.endsWith('.gz') ? gunzipSync(content) : Buffer.from(content)).toString('utf8')

// Generation writes what it finds there, so a translation left over from other sources would go
// unnoticed into every project.
it('ships the evaluator as its maintained sources translate now', () => {
  const built = buildCheckEvaluation()
  const shipped = readdirSync(checkEvaluationDirectory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(checkEvaluationDirectory, join(entry.parentPath, entry.name)))
  expect(shipped.sort()).toEqual(Object.keys(built).sort())
  expect(
    shipped.filter(
      (name) =>
        text(name, readFileSync(join(checkEvaluationDirectory, name))) !== text(name, built[name]!),
    ),
    'stale files: run node --import tsx scripts/build-check-evaluation.ts',
  ).toEqual([])
}, 300_000)

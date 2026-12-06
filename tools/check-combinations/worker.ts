import { openSync, readFileSync, writeSync } from 'node:fs'
import { runQuestions, type Session, type Tally } from './batch.js'
import { operandForms } from './forms.js'
import { buildSpace, type ServerFacts } from './plan.js'
import { prepareServer } from './server.js'
import { questionsOf } from './space-questions.js'
import { allRows } from './values.js'

// Runs the combinations it is told to, one list after another. What it is about to do, and how
// long that is given, stands in its progress file, for a parent that can end it: neither the
// server nor the evaluator gives way to a clock in their own thread.
export type Told = {
  readonly positions: readonly number[]
  // The operand forms asked, all of them where none are named.
  readonly forms: readonly string[] | undefined
}
export type Done = { readonly tally: Tally } | { readonly failure: string }
export type Doing = {
  readonly count: number
  readonly phase: string
  // The positions of the list it is at.
  readonly from: number
  readonly to: number
  readonly seconds: number
}

const [factsPath, progressPath] = process.argv.slice(2) as [string, string]
const progressWidth = 200
const progress = openSync(progressPath, 'w')
let count = 0
const tell = (phase: string, from: number, to: number, seconds: number): void => {
  const doing: Doing = { count: ++count, phase, from, to, seconds }
  writeSync(progress, JSON.stringify(doing).padEnd(progressWidth), 0)
}

tell('starting', 0, 0, 300)
const facts = JSON.parse(readFileSync(factsPath, 'utf8')) as ServerFacts
const space = buildSpace(facts)
const session: Session = { pg: await prepareServer(), context: facts.context, values: new Map() }

process.on('message', (told: Told) => {
  void (async () => {
    let done: Done
    try {
      done = {
        tally: await runQuestions(
          session,
          questionsOf(space, told.positions).map((question) =>
            told.forms === undefined
              ? question
              : {
                  ...question,
                  forms: (question.forms ?? operandForms.map((form) => form.name)).filter((form) =>
                    told.forms!.includes(form),
                  ),
                },
          ),
          allRows,
          tell,
        ),
      }
    } catch (cause) {
      done = { failure: cause instanceof Error ? (cause.stack ?? cause.message) : String(cause) }
    }
    tell('waiting', 0, 0, 3600)
    process.send!(done)
  })()
})
process.on('disconnect', () => process.exit())
process.send!({ ready: true })

import type { Answer } from './questions.js'
import type { Outcome } from './run-entries.js'

// What a case comes to, each case to exactly one.
export const buckets = [
  'agrees',
  'wrong value',
  'wrong error',
  'generator fault',
  'undecided by the database',
  'unsupported',
  'refused by the server',
  'over budget',
] as const
export type Bucket = (typeof buckets)[number]

export const findingBuckets = ['wrong value', 'wrong error', 'generator fault'] as const
export type FindingBucket = (typeof findingBuckets)[number]
export const isFinding = (bucket: Bucket): bucket is FindingBucket =>
  (findingBuckets as readonly string[]).includes(bucket)

// What our side came to for a case: what the evaluator gave, or why it was not run.
export type Ours =
  | Outcome
  | { readonly kind: 'unsupported'; readonly reason: string }
  | { readonly kind: 'refused'; readonly code: string }
  | { readonly kind: 'over budget'; readonly limit: string }

export function bucketOf(server: Answer, ours: Ours): Bucket {
  if (server.kind === 'large') return 'over budget'
  switch (ours.kind) {
    case 'over budget':
      return 'over budget'
    case 'refused':
      return 'refused by the server'
    case 'unsupported':
    case 'unimplemented':
      return 'unsupported'
    case 'threw':
      return 'generator fault'
    case 'unknown':
      return 'undecided by the database'
    case 'present':
      // Known to be there and computed without failing, though not what it is.
      if (server.kind === 'error') return 'wrong error'
      return server.kind === 'null' ? 'wrong value' : 'undecided by the database'
    case 'error':
      return server.kind === 'error' && server.code === ours.code ? 'agrees' : 'wrong error'
    case 'null':
      if (server.kind === 'error') return 'wrong error'
      return server.kind === 'null' ? 'agrees' : 'wrong value'
    case 'value':
      if (server.kind === 'error') return 'wrong error'
      return server.kind === 'value' && server.text === ours.text ? 'agrees' : 'wrong value'
    default:
      // An outcome of neither is a bucket this list lacks, and the run says so.
      throw new Error(`Unclassified case: ${JSON.stringify(ours satisfies never)}`)
  }
}

export const answerText = (server: Answer): string => {
  if (server.kind === 'value') return `value ${server.text}`
  return server.kind === 'error' ? `error ${server.code}` : server.kind
}

export const oursText = (ours: Ours): string => {
  switch (ours.kind) {
    case 'value':
      return `value ${ours.text}`
    case 'error':
    case 'refused':
      return `${ours.kind} ${ours.code}`
    case 'threw':
      return `threw ${ours.message}`
    case 'unsupported':
      return `unsupported: ${ours.reason}`
    case 'over budget':
      return `over budget: ${ours.limit}`
    default:
      return ours.kind
  }
}

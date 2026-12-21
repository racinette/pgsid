import { readFileSync } from 'fs'
import { parse as parseYaml } from 'yaml'
import type { ZodIssue } from 'zod'
import { configSchema, removedSettings, type Config } from './schema.js'

export interface LoadConfigOptions {
  configPath?: string
}

export function loadConfig(opts: LoadConfigOptions = {}): Config {
  const path = opts.configPath ?? findConfigPath()
  const raw = readFileSync(path, 'utf-8')
  return parseConfigString(raw, path)
}

export function parseConfigString(raw: string, path = '<string>'): Config {
  const yaml = parseYaml(raw)
  const result = configSchema.safeParse(yaml)
  if (!result.success) {
    const issues = result.error.issues
      .flatMap((i) => [
        ...removed(i).map((key) => `  at ${key}: ${removedSettings[key]!}`),
        ...(unrecognized(i)
          ? []
          : [`  at ${i.path.length ? i.path.join('.') : 'the top level'}: ${issueMessage(i)}`]),
      ])
      .join('\n')
    throw new ConfigError(`Invalid config in ${path}:\n${issues}`)
  }
  return result.data
}

// The removed settings among the keys an issue does not recognize, by their paths.
const removed = (issue: ZodIssue): string[] =>
  issue.code === 'unrecognized_keys'
    ? issue.keys
        .map((key) => [...issue.path, key].join('.'))
        .filter((key) => removedSettings[key] !== undefined)
    : []

// Whether an issue is only that it does not recognize removed settings, each already told.
const unrecognized = (issue: ZodIssue): boolean =>
  issue.code === 'unrecognized_keys' && removed(issue).length === issue.keys.length

// A key written with nothing after its colon is null in YAML, not an empty object.
const issueMessage = (issue: ZodIssue): string => {
  const key = issue.path.at(-1)
  if (missing(issue)) return 'Required, but missing'
  return issue.code === 'invalid_type' &&
    issue.expected === 'object' &&
    issue.received === 'null' &&
    key !== undefined
    ? `Expected an object, but the key has no value; an empty object is written \`${String(key)}: {}\``
    : issue.message
}

// A required key that is absent, also one taking any of several forms, which zod reports as
// a union none of whose forms matched.
const missing = (issue: ZodIssue): boolean =>
  (issue.code === 'invalid_type' && issue.received === 'undefined') ||
  (issue.code === 'invalid_union' &&
    issue.unionErrors.every(
      (error) =>
        error.issues.length > 0 &&
        error.issues.every(
          (inner) => missing(inner) && inner.path.join('.') === issue.path.join('.'),
        ),
    ))

export function findConfigPath(cwd: string = process.cwd()): string {
  const candidates = ['pgsid.yaml', 'pgsid.yml']
  for (const c of candidates) {
    try {
      const stat = readFileSync(cwd + '/' + c)
      if (stat) return cwd + '/' + c
    } catch {
      // try next
    }
  }
  throw new ConfigError(`No pgsid.yaml or pgsid.yml found in ${cwd}`)
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

import { readFileSync } from 'fs'
import { parse as parseYaml } from 'yaml'
import type { ZodIssue } from 'zod'
import { configSchema, type Config } from './schema.js'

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
      .map((i) => `  at ${i.path.length ? i.path.join('.') : 'the top level'}: ${issueMessage(i)}`)
      .join('\n')
    throw new ConfigError(`Invalid config in ${path}:\n${issues}`)
  }
  return result.data
}

// A key written with nothing after its colon is null in YAML, not an empty object.
const issueMessage = (issue: ZodIssue): string => {
  const key = issue.path.at(-1)
  return issue.code === 'invalid_type' &&
    issue.expected === 'object' &&
    issue.received === 'null' &&
    key !== undefined
    ? `Expected an object, but the key has no value; an empty object is written \`${String(key)}: {}\``
    : issue.message
}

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

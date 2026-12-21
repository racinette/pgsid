import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { goRuntimeModule } from './go/runtime-source.js'
import { generatorVersion } from './shared/binding-manifest.js'

// The version of the runtime package a project depends on, read before anything is generated:
// generated code runs only on the package of the generator's own version.
export const runtimePackages = {
  typescript: {
    name: '@pgsid/runtime',
    install: (version: string) => `npm install @pgsid/runtime@${version}`,
  },
  go: {
    name: goRuntimeModule,
    install: (version: string) => `go get ${goRuntimeModule}@v${version}`,
  },
  rust: { name: 'pgsid', install: (version: string) => `cargo add pgsid@=${version}` },
} as const
export type RuntimeTarget = keyof typeof runtimePackages

export interface RuntimeDependency {
  // The file the version was read from.
  readonly manifest: string
  readonly version: string
}

export class RuntimeVersionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RuntimeVersionError'
  }
}

// The nearest file of a name at or above a directory. Each path looked at goes into `looked`,
// found or not: one appearing or going away changes the answer.
const nearest = (directory: string, name: string, looked: Set<string>): string | undefined => {
  for (let current = directory; ; current = dirname(current)) {
    const path = join(current, name)
    looked.add(path)
    if (existsSync(path)) return path
    if (dirname(current) === current) return undefined
  }
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

// The package in the nearest node_modules at or above the output, which is where the project's
// compiler and its imports find it; the directories Node adds for the running program are not
// the project's.
const typescriptDependency = (root: string, looked: Set<string>): RuntimeDependency | undefined => {
  const manifest = nearest(
    root,
    join('node_modules', runtimePackages.typescript.name, 'package.json'),
    looked,
  )
  if (!manifest) return undefined
  const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }
  return typeof version === 'string' ? { manifest, version } : undefined
}

// The module's version in the go.mod that encloses the output: the required one, or where the
// module is replaced by a directory, the version that directory's module declares of itself.
const goDependency = (root: string, looked: Set<string>): RuntimeDependency | undefined => {
  const manifest = nearest(root, 'go.mod', looked)
  if (!manifest) return undefined
  const text = readFileSync(manifest, 'utf8').replace(/\/\/[^\n]*/gu, '')
  const module = escaped(goRuntimeModule)
  const replaced = new RegExp(
    `^\\s*(?:replace\\s+)?${module}(?:\\s+v\\S+)?\\s*=>\\s*(\\S+)(?:\\s+v(\\S+))?\\s*$`,
    'mu',
  ).exec(text)
  if (replaced) {
    const [, target, version] = replaced
    if (version) return { manifest, version }
    const declared = resolve(dirname(manifest), target!, 'version.go')
    looked.add(declared)
    const found = existsSync(declared)
      ? /^const Version = "([^"]+)"$/mu.exec(readFileSync(declared, 'utf8'))
      : null
    return found ? { manifest: declared, version: found[1]! } : undefined
  }
  const required = new RegExp(`^\\s*(?:require\\s+)?${module}\\s+v(\\S+)`, 'mu').exec(text)
  return required ? { manifest, version: required[1]! } : undefined
}

// The crate's version in the Cargo.lock of the crate that encloses the output; where there is no
// lock file, or it does not hold the crate yet, the version its Cargo.toml requires, or that of
// the crate a path dependency names.
const rustDependency = (root: string, looked: Set<string>): RuntimeDependency | undefined => {
  const manifest = nearest(root, 'Cargo.toml', looked)
  if (!manifest) return undefined
  const lock = nearest(dirname(manifest), 'Cargo.lock', looked)
  const locked = lock
    ? /^\[\[package\]\]\nname = "pgsid"\nversion = "([^"]+)"/mu.exec(readFileSync(lock, 'utf8'))
    : null
  if (lock && locked) return { manifest: lock, version: locked[1]! }
  const text = readFileSync(manifest, 'utf8')
  const line = /^pgsid\s*=\s*(.+)$/mu.exec(text)?.[1]
  if (line === undefined) return undefined
  const required = /^"([^"]+)"|\bversion\s*=\s*"([^"]+)"/u.exec(line)
  if (required)
    return { manifest, version: (required[1] ?? required[2])!.replace(/^[=^~\s]+/u, '') }
  const path = /\bpath\s*=\s*"([^"]+)"/u.exec(line)?.[1]
  if (path === undefined) return undefined
  const named = isAbsolute(path) ? path : resolve(dirname(manifest), path)
  const declared = join(named, 'Cargo.toml')
  looked.add(declared)
  const version = existsSync(declared)
    ? /^version\s*=\s*"([^"]+)"/mu.exec(readFileSync(declared, 'utf8'))?.[1]
    : undefined
  return version === undefined ? undefined : { manifest: declared, version }
}

export const runtimeDependency = (
  target: RuntimeTarget,
  outputRoot: string,
  looked: Set<string> = new Set(),
): RuntimeDependency | undefined =>
  ({ typescript: typescriptDependency, go: goDependency, rust: rustDependency })[target](
    outputRoot,
    looked,
  )

// The targets whose generated code imports the runtime package, so a project without it cannot
// compile what is generated. Another target's output holds the runtime it runs on.
const imported: ReadonlySet<RuntimeTarget> = new Set(['rust', 'go'])

// Whether an output lies in a project whose dependencies can be read. A Go output that no go.mod
// encloses is given its import path by the configuration, or the Go target reports it; there is
// then no manifest that could name the module.
const readable = (target: RuntimeTarget, root: string, looked: Set<string>): boolean =>
  target !== 'go' || nearest(root, 'go.mod', looked) !== undefined

/**
 * Fails where an output of a target lies in a project that depends on a runtime package of another
 * version than the generator's, naming both versions and the command that installs the
 * generator's, and where the generated code imports the package and the project does not depend on
 * it. Returns the files the versions were looked for in.
 */
export function assertRuntimeVersions(
  targets: readonly { readonly id: string; readonly outputRoots: readonly string[] }[],
  version = generatorVersion(),
): string[] {
  const looked = new Set<string>()
  const problems = new Set<string>()
  for (const target of targets) {
    if (!Object.hasOwn(runtimePackages, target.id)) continue
    const id = target.id as RuntimeTarget
    const { name, install } = runtimePackages[id]
    for (const root of target.outputRoots) {
      const found = runtimeDependency(id, root, looked)
      if (found && found.version !== version)
        problems.add(
          `${found.manifest} has ${name} ${found.version}, and this is pgsid ${version}: generated code runs on the runtime package of the generator's version; install it with \`${install(version)}\`, or run pgsid ${found.version}`,
        )
      else if (!found && imported.has(id) && readable(id, root, looked))
        problems.add(
          `${root} is in no project that depends on ${name}, and this is pgsid ${version}: generated code imports the runtime package of the generator's version; install it with \`${install(version)}\``,
        )
    }
  }
  if (problems.size) throw new RuntimeVersionError([...problems].join('\n'))
  return [...looked]
}

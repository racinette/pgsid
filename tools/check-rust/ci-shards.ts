import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const CODEGEN_GOLDENS_SUITE = 'tests/unit/codegen-goldens.test.ts'
const REGEX_REPLACE_SUITE = 'tests/sql-semantics/check-regex-replace.test.ts'

export interface AffectedShardPlan {
  shards: string[][]
  hasCodegenGoldens: boolean
  hasRegexReplace: boolean
}

export function planAffectedShards(
  suites: readonly string[],
  options: { suitesPerShard?: number; maxShards?: number } = {},
): AffectedShardPlan {
  const suitesPerShard = options.suitesPerShard ?? 60
  const maxShards = options.maxShards ?? 20
  let hasCodegenGoldens = false
  let hasRegexReplace = false
  const parallel: string[] = []
  for (const suite of suites) {
    if (suite === CODEGEN_GOLDENS_SUITE) hasCodegenGoldens = true
    else if (suite === REGEX_REPLACE_SUITE) hasRegexReplace = true
    else if (suite.length > 0) parallel.push(suite)
  }
  const hashed = parallel
    .map((suite) => ({
      suite,
      hash: createHash('sha1').update(`/${suite}`).digest('hex'),
    }))
    .sort((left, right) => (left.hash < right.hash ? -1 : left.hash > right.hash ? 1 : 0))
  const shardCount =
    hashed.length === 0 ? 0 : Math.min(maxShards, Math.ceil(hashed.length / suitesPerShard))
  const shards: string[][] = Array.from({ length: shardCount }, () => [])
  for (const [index, entry] of hashed.entries()) {
    shards[index % shardCount]!.push(entry.suite)
  }
  return { shards, hasCodegenGoldens, hasRegexReplace }
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isEntrypoint) {
  const [inputFile, outputDir, explicitGithubOutput] = process.argv.slice(2)
  if (!inputFile || !outputDir) {
    throw new Error('usage: ci-shards.ts <suites-file> <output-dir> [github-output]')
  }
  const suites = readFileSync(inputFile, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const plan = planAffectedShards(suites)
  mkdirSync(outputDir, { recursive: true })
  for (const [index, shard] of plan.shards.entries()) {
    writeFileSync(join(outputDir, `shard-${index + 1}.txt`), shard.join('\n') + '\n')
  }
  const shardNumbers = plan.shards.map((_, index) => index + 1)
  const outputs = [
    `shards=${JSON.stringify(shardNumbers)}`,
    `has_parallel=${plan.shards.length > 0}`,
    `has_codegen_goldens=${plan.hasCodegenGoldens}`,
    `has_regex_replace=${plan.hasRegexReplace}`,
  ]
  const githubOutput = explicitGithubOutput ?? process.env['GITHUB_OUTPUT']
  if (githubOutput) {
    appendFileSync(githubOutput, outputs.join('\n') + '\n')
  }
  const parallelCount = plan.shards.reduce((sum, shard) => sum + shard.length, 0)
  process.stderr.write(
    `Planned ${parallelCount} parallel suite(s) across ${plan.shards.length} shard(s); serial: codegen-goldens=${plan.hasCodegenGoldens}, regex-replace=${plan.hasRegexReplace}.\n`,
  )
}

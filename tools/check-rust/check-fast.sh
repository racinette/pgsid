#!/usr/bin/env bash
set -euo pipefail

# The per-change tier: the evaluator crate's and the Go transpiler's own tests, then only the test
# suites whose result can differ from their last recorded run. Every run of a suite records what it
# depended on, so a suite with no record yet is run once here and selected again only when
# something it depends on changes. The assets are built first because the records compare what the
# suites read, built assets included, with the current tree. The full tier, check.sh, runs every
# owner.
# PGSID_CHECK_WORKERS sets parallel suites; PGSID_CHECK_ASSETS=prebuilt skips the asset build
# where a CI job already built them.

repo_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$repo_dir"
workers="${PGSID_CHECK_WORKERS:-2}"
export GOFLAGS="${GOFLAGS:+$GOFLAGS }-trimpath"
# Builds stay out of ~/.cache/go-build, in the cache the test setup trims (tools/check-rust/go-cache.ts).
export GOCACHE="${PGSID_CHECK_GO_CACHE_DIR:-/tmp/pgsid-check-rust-go-cache}"
[[ "${PGSID_CHECK_ASSETS:-}" == prebuilt ]] || bash scripts/build-check-rust-wasm.sh
cargo test --quiet --locked --manifest-path crates/check-evaluator/Cargo.toml
go -C tools/check-transpiler/go test ./...
mapfile -t suites < <(node --import tsx tools/check-rust/affected.ts)
if ((${#suites[@]} == 0)); then
  echo "No suites are affected."
  exit 0
fi
# The generated-tree goldens and regex-replace suite run alone, because their limits are not meant
# for a loaded machine.
parallel=()
alone=()
regex_replace=()
for suite in "${suites[@]}"; do
  if [[ "$suite" == tests/unit/codegen-goldens.test.ts ]]; then
    alone+=("$suite")
  elif [[ "$suite" == tests/sql-semantics/check-regex-replace.test.ts ]]; then
    regex_replace+=("$suite")
  else
    parallel+=("$suite")
  fi
done
echo "Running ${#suites[@]} affected suites."
if ((${#parallel[@]})); then
  node node_modules/vitest/vitest.mjs run "${parallel[@]}" --maxWorkers="$workers"
fi
if ((${#alone[@]})); then
  node node_modules/vitest/vitest.mjs run "${alone[@]}" --maxWorkers=1
fi
if ((${#regex_replace[@]})); then
  GOMAXPROCS=1 GOGC=25 node node_modules/vitest/vitest.mjs run "${regex_replace[@]}" --maxWorkers=1
fi

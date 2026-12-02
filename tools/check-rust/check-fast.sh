#!/usr/bin/env bash
set -euo pipefail

# The per-change tier: structural checks, then only the CHECK owner suites whose result can differ
# from their last recorded run. Every run of a suite records what it depended on, so a suite with
# no record yet is run once here and selected again only when something it depends on changes.
# The assets are built first because the records compare what the suites read, built assets
# included, with the current tree. The full tier, check.sh, runs every owner.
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
# The structural tests the full tier also runs; the generated-tree goldens stay serial because
# their fixed time limit is not meant for a loaded machine.
node node_modules/vitest/vitest.mjs run tests/unit/catalog tests/unit/config.test.ts \
  tests/sql-semantics/check-gate-coverage.test.ts --maxWorkers="$workers"
node node_modules/vitest/vitest.mjs run tests/unit/codegen-goldens.test.ts --maxWorkers=1
mapfile -t suites < <(node --import tsx tools/check-rust/affected.ts)
if ((${#suites[@]} == 0)); then
  echo "No CHECK owner suites are affected."
  exit 0
fi
echo "Running ${#suites[@]} affected CHECK owner suites."
node node_modules/vitest/vitest.mjs run "${suites[@]}" --maxWorkers="$workers"

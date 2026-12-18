#!/usr/bin/env bash
set -euo pipefail

repo_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
timezone_build_dir=${1:-/tmp/pgsid-check-timezone-data}
mkdir -p "$timezone_build_dir"
cargo run --quiet --locked --offline \
  --manifest-path "$repo_dir/tools/check-timezone-data/Cargo.toml" -- \
  "$repo_dir/vendor/postgresql-timezone/tzdata.zi" "$timezone_build_dir/tables.rs"

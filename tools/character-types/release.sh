# Sourced by the scripts that measure a release: a directory of its own for the release's files, and
# the table written where the evaluator's are packed from.
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/pgsid-characters-XXXXXX")
trap 'rm -rf "${work:?}"' EXIT

# release <address> <tar's options> <path>...: the paths of a release, and what it is known by.
release() {
  local address=$1
  shift
  curl -sSf --retry 5 --retry-all-errors -o "$work/release" "$address"
  source="${address##*/} sha256 $(sha256sum < "$work/release" | cut -d' ' -f1)"
  tar -xf "$work/release" -C "$work" --no-same-owner --strip-components=1 "$@"
  rm "$work/release"
}

# publish <name>: the table on the standard input as that library's, packed with all the others.
publish() {
  cat > "$work/table"
  mv "$work/table" "$here/../../vendor/character-types/$1.txt"
  [[ -n "${MEASURE_ONLY:-}" ]] || node "$here/generate.mjs"
}

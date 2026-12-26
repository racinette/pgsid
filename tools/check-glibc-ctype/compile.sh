#!/usr/bin/env bash
set -euo pipefail

# compile.sh <localedata> <output>: compiles every locale of a glibc release's localedata directory
# that has character classes, in UTF-8. Of the release it reads locales and charmaps/UTF-8 alone.
localedata=$(cd "$1" && pwd)
mkdir -p "$2"
output=$(cd "$2" && pwd)
export I18NPATH="$localedata"
for source in $(grep -lE '^LC_CTYPE' "$localedata"/locales/*); do
  name=$(basename "$source")
  case "$name" in
    i18n* | iso14651* | translit* | POSIX | cns*) continue ;;
    *@*) locale="${name%%@*}.UTF-8@${name#*@}" ;;
    *) locale="$name.UTF-8" ;;
  esac
  # A warning about another category is an exit status too.
  localedef --no-archive -c -f "$localedata/charmaps/UTF-8" -i "$source" "$output/$locale" \
    >/dev/null 2>&1 || true
  [[ -e "$output/$locale/LC_CTYPE" ]] || echo "no character classes of $name" >&2
done

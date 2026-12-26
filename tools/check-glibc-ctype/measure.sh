#!/usr/bin/env bash
set -euo pipefail

# measure.sh <version>: writes vendor/glibc-ctype/<version>.txt from the GNU release of that version
# and packs every version's file into the evaluator. This is all that a new version takes, besides
# building the packages.
# measure.sh <version>-<distribution> <i18n directory> <source>: the same from the locale sources of
# a distribution that changed a version's tables.
# Nothing of a release is run: its locales are compiled by the localedef at hand and read by the
# library at hand.
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
library=$1
work=$(mktemp -d "${TMPDIR:-/tmp}/pgsid-glibc-XXXXXX")
trap 'rm -rf "${work:?}"' EXIT
if [[ $# == 1 ]]; then
  curl -sSfo "$work/release" "https://ftp.gnu.org/gnu/glibc/glibc-$library.tar.xz"
  source="GNU glibc-$library.tar.xz sha256 $(sha256sum < "$work/release" | cut -d' ' -f1)"
  tar -xJf "$work/release" -C "$work" --no-same-owner --strip-components=1 \
    "glibc-$library/localedata/"{locales,charmaps/UTF-8,SUPPORTED}
  rm "$work/release"
  i18n="$work/localedata"
else
  i18n=$(cd "$2" && pwd)
  source=$3
fi

# The order of a locale is most of the work of compiling it, and nothing here reads it.
mkdir "$work/compiled" "$work/sources" "$work/sources/locales"
for file in "$i18n"/locales/*; do
  sed '/^LC_COLLATE/,/^END LC_COLLATE/d' "$file" > "$work/sources/locales/${file##*/}"
done
cp -r "$i18n/charmaps" "$work/sources/charmaps"

# A locale is a file named after a language, a country and a variant, or C.
export I18NPATH="$work/sources" work
(cd "$work/sources/locales" && grep -lE '^LC_CTYPE' -- *) |
  grep -E '^(C|[a-z]{2,3}(_[A-Z]{2})?(@[a-z]+)?)$' > "$work/names"
compile() {
  case "$1" in
    *@*) locale="${1%%@*}.UTF-8@${1#*@}" ;;
    *) locale="$1.UTF-8" ;;
  esac
  # A warning about another category, and one that is missing, is an exit status too.
  localedef --no-archive -c -f UTF-8 -i "$I18NPATH/locales/$1" "$work/compiled/$locale" \
    > /dev/null 2>&1 || true
  [[ -e "$work/compiled/$locale/LC_CTYPE" ]] || echo "no character type of $1" >&2
}
export -f compile
xargs -P"${JOBS:-4}" -I{} bash -c 'compile {}' < "$work/names"

cc -O2 -o "$work/measure" "$here/measure.c"
{
  echo "library $library"
  echo "source $source"
  # The locales whose name stands for UTF-8 without saying so.
  echo "unnamed $(sed -nE 's/^([^. #/]+)[ /]UTF-8.*/\1/p' "$i18n/SUPPORTED" | sort -u | tr '\n' ' ')" |
    sed 's/ $//'
  (cd "$work/compiled" && LC_ALL=C ls) | LOCPATH="$work/compiled" xargs "$work/measure"
} > "$work/table"
mv "$work/table" "$here/../../vendor/glibc-ctype/$library.txt"
[[ -n "${MEASURE_ONLY:-}" ]] || node "$here/generate.mjs"

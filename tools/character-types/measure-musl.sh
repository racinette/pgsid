#!/usr/bin/env bash
set -euo pipefail

# measure-musl.sh <version> [<name>]: writes vendor/character-types/musl-<name>.txt from the musl
# release of that version, and packs every library's file into the evaluator. The name is the
# version's first two numbers where none is given: no server tells its musl's version, and the
# releases of one line have had one table.
. "$(dirname "${BASH_SOURCE[0]}")/release.sh"
version=$1
name=${2:-${version%.*}}
release "https://musl.libc.org/releases/musl-$version.tar.gz" "musl-$version/src/ctype"

mkdir "$work/objects"
renamed=()
for function in iswdigit iswalpha iswupper iswspace iswalnum iswgraph iswlower iswprint iswpunct \
  towlower towupper; do
  renamed+=(--redefine-sym "$function=musl_$function")
done
for file in iswdigit iswalpha iswupper iswspace iswalnum iswgraph iswlower iswprint iswpunct \
  towctrans; do
  cc -O2 -w -fno-builtin '-Dweak_alias(old, new)=' -c \
    -o "$work/objects/$file.o" "$work/src/ctype/$file.c"
  objcopy "${renamed[@]}" "$work/objects/$file.o"
done
cc -O2 '-DSOURCE="sources/musl.h"' -o "$work/measure" "$here/measure.c" "$work"/objects/*.o
{
  echo "library musl $name"
  echo "source $source"
  echo "codepoint *"
  "$work/measure" '*'
} | publish "musl-$name"

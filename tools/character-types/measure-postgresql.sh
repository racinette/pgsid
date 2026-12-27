#!/usr/bin/env bash
set -euo pipefail

# measure-postgresql.sh <version>: writes vendor/character-types/postgresql-<version>.txt from the
# character tables and functions PostgreSQL's builtin provider has from that version on, and packs
# every library's file into the evaluator.
. "$(dirname "${BASH_SOURCE[0]}")/release.sh"
version=$1
release "https://ftp.postgresql.org/pub/source/v$version/postgresql-$version.tar.bz2" \
  "postgresql-$version/src/common/"unicode_{case,category}.c \
  "postgresql-$version/src/include/common/"unicode_{case,category}{,_table}.h

locales=(C.UTF-8)
strings=()
if grep -q 'unicode_strfold' "$work/src/include/common/unicode_case.h"; then
  locales+=(PG_UNICODE_FAST)
  strings=(-DSTRINGS)
fi
cc -O2 -w "${strings[@]}" '-DSOURCE="sources/postgresql.h"' \
  -I"$here/postgresql" -I"$work/src/include" \
  -o "$work/measure" "$here/measure.c" "$work"/src/common/*.c
{
  echo "library postgresql $version"
  echo "source $source"
  echo "codepoint *"
  echo "unnamed PG_UNICODE_FAST"
  "$work/measure" "${locales[@]}"
} | publish "postgresql-$version"

# Vendor inputs

What the CHECK evaluator's generated tables are built from. Data copied from the
PostgreSQL source tree:

- `postgresql-timezone`: the compiled-in time zone database and the default
  abbreviation set, read by `scripts/generate-check-timezone-data.sh`.
- `postgresql-unicode`: the Unicode category and normalization tables, read by
  `scripts/generate-check-unicode-data.sh`.

Data measured from a program's own library:

- `glibc-ctype`: the character classes and case mappings of each glibc version
  in `en_US.UTF-8`, with the locales that have the same ones, those that differ
  beyond ASCII alone, and those whose ASCII differs. Each file names the GNU
  release it was measured from, and the distribution package that gave the same
  tables where one was measured too. `tools/check-glibc-ctype/compile.sh`
  compiles a release's locales with the `localedef` at hand, and
  `tools/check-glibc-ctype/measure.c`, run with `LOCPATH` naming them, prints
  such a file. A version whose tables a distribution is known to have changed
  has no file. `tools/check-glibc-ctype/generate.mjs` packs the files.

PGlite and its `plpgsql_check` extension are ordinary npm dependencies.

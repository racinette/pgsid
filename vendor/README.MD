# Vendor inputs

What the CHECK evaluator's generated tables are built from. Data copied from the
PostgreSQL source tree:

- `postgresql-timezone`: the compiled-in time zone database and the default
  abbreviation set, read by `scripts/generate-check-timezone-data.sh`.
- `postgresql-unicode`: the Unicode category and normalization tables, read by
  `scripts/generate-check-unicode-data.sh`.

Data measured from a program's own library:

- `glibc-ctype`: the character classes and case mappings of each glibc release
  in every locale it has: the table most of them share, and each other one's
  differences from it. A file names the release it was measured from, or the
  distribution whose locales have other tables under the same version.
  `tools/check-glibc-ctype/measure.sh <version>` fetches a release's locale
  sources, compiles them with the `localedef` at hand, writes its file and packs
  all of them into the evaluator with `tools/check-glibc-ctype/generate.mjs`,
  which also writes the names of the releases into the settings of each
  language and into the connection's query.

PGlite and its `plpgsql_check` extension are ordinary npm dependencies.

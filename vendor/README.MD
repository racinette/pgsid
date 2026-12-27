# Vendor inputs

What the CHECK evaluator's generated tables are built from. Data copied from the
PostgreSQL source tree:

- `postgresql-timezone`: the compiled-in time zone database and the default
  abbreviation set, read by `scripts/generate-check-timezone-data.sh`.
- `postgresql-unicode`: the Unicode category and normalization tables, read by
  `scripts/generate-check-unicode-data.sh`.

Data measured from the sources PostgreSQL reads its characters by:

- `character-types`: the character classes, the case mappings and the order of
  each release of glibc, of musl and of PostgreSQL's own builtin provider that
  changed them, in every locale it has: the table most of them share, and each
  other one's differences from it. A file names the release it was measured
  from, or the distribution whose locales have other tables under the same
  version. `tools/character-types/measure-glibc.sh <version>`, `measure-musl.sh`
  and `measure-postgresql.sh` each fetch a release, write its file and pack all
  of them into the evaluator with `generate.mjs`, which also writes the names of
  the libraries into the settings of each language and into the connection's
  query.

PGlite and its `plpgsql_check` extension are ordinary npm dependencies.

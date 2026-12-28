# Character types

How pgsid knows what PostgreSQL makes of a character: which classes it is in,
what its other case is, and where it sorts. PostgreSQL has no answer of its own
for most databases. It asks a source, by the locale of a collation, and the
answer changes with the source's version.

## What a character type is made of

- A **source** is what the server reads its characters by: `glibc`, `musl`, or
  `postgresql` for the locales of its builtin provider. ICU is not one of them.
- A **library** is one version of a source, such as `glibc 2.41`. Each source
  also has an entry of its own name, which stands for a version that is not
  known.
- A **locale** is named without its codeset, `tr_TR` for `tr_TR.UTF-8`. In a
  library it has a table: for each code point its classes, its lower and its
  upper case. The builtin provider's locales with full case mapping also have
  the characters whose case is several characters, the title case, the folded
  case, and what decides whether a sigma ends a word.
- The **common table** of a library is that of most of its locales. Any other
  locale is held as its **difference** from it.
- The **order** is not held as a table. A locale either orders text by its
  characters' code points or is not decided.

A character type in the evaluator is a number, made of the place of the library,
the place of the difference, and whether it is the database's own locale. That
last part matters because a regular expression maps ASCII as C does under the
database's own locale and as the locale does under any other.

An entry for a version that is not known, and a held version that lacks the
locale, decide ASCII alone, and of it only what every held version treats alike. What the
held versions agree on beyond ASCII is not taken to hold of another.
A captured profile is the one way to state the tables themselves: it is the
database's own and has no source.

## How the tables are packed

`vendor/character-types` has one text file for each library, measured from the
release's source. `tools/character-types/generate.mjs` packs them into <!-- espalier-debt: names_source (which program packs the tables is a fact of the code; the text has to say what packing does) -->
`ctype_tables.generated.rs`. The common tables form a chain: the first is empty,
and each other is written as what it changes in the one it is nearest to, whatever
source that is of. A version that changed nothing costs a name. The evaluator
unfolds a chain when a text has a character that needs it; ASCII under a locale
that treats it as C does needs none.

Class tables, case tables and the tables of the full mapping are constants of
their own, each read by the functions that need it, so that a program that
matches a pattern has none of the full mapping.

## How the server is asked

The connection's query reports the locale's name with its provider, the library
and the server's version, as `defaultCtype`, `defaultCollation`,
`regexCharacterProfile` and `serverVersion`.

- glibc tells its version through `pg_collation_actual_version`. A distribution
  may have changed the tables under a version, so the query also asks for the
  class of a few characters, chosen by the script so that they tell the held
  tables of one version from each other. An answer that no table of the version
  gives is reported as changed, and taken as `glibc`.
- musl tells no version. The same kind of characters tells its lines of releases
  from each other.
- The builtin provider is of the server, so the server's version tells it.

## Adding a version

Run the source's script with the release's number:

```sh
tools/character-types/measure-glibc.sh 2.43
tools/character-types/measure-musl.sh 1.2.5
tools/character-types/measure-postgresql.sh 18.6
```

It fetches the release, measures it, writes its file and packs all of them. Only
data of a release is compiled for glibc; of musl and of PostgreSQL, the functions
that read the tables are compiled and called. A musl release is written under its
line of releases. Packing fails where no character tells two held tables apart
that the server's answer has to, and where a table maps characters to the letters
of an English month or day in a way no held one does.

For the builtin provider, a file is needed for each release that changed the
tables or the mapping, and a server is taken to have those of the newest held
release of its major version that is not newer than itself. A new major version is
not taken to have an older one's. Read `unicode_case.c`, `unicode_category.c` and
the provider's functions of the release before adding it: the script measures the
tables, and the rules for a word's end and for a word's start are the
evaluator's. Where a rule changed, the evaluator needs both, chosen by the
library.

A release may also have changed the types and the headers of the functions the
script calls, and then the script fails to compile. Mend the source's header, and
the stand-in for the server's own headers beside it, so that they compile with
every release; then measure the held releases again, whose files must come out as
they were. Compare how the functions take a text's length even where they
compile, since a compiler passes a changed convention over.

Then build the evaluator and the runtime packages. A version of glibc or musl
needs no more where its script gave no error. For a new major version of
PostgreSQL, add its server to those the test names, with the contexts that read
it, and capture its answers. The capture also compares every character's classes
and mappings under the server's builtin locales with the tables:

```sh
pnpm build && pnpm runtime-packages:build
PGSID_TEST_LOCALE_SERVER_URL=postgres://… pnpm vitest run tests/sql-semantics/check-locale-ctype.test.ts
```

## Adding a source

1. A header in `tools/character-types/sources` that gives `measure.c` the <!-- espalier-debt: names_source (the steps for a new source name its files; they belong with the guidance of the tools) -->
   source's class and case functions, and a script beside the others that fetches
   a release and names its locales.
2. The source's name in `generate.mjs`, which gives its libraries their places
   and refuses a table whose ASCII digits, letters or spaces are not C's.
3. In `ctype.rs`, how a locale's name tells the source, where the library alone
   does not, and whether its order is by code point.
4. In the connection's query, what the server reports of the source and its
   version.
5. The provider's own path through each function, read in PostgreSQL's source:
   regular expressions, `ILIKE`, `lower`, `upper`, `initcap` and `casefold` each
   have one, and they differ by provider.

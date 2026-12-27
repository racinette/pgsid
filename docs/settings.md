# Server and session settings

Many PostgreSQL results depend on the deployment: its time zone, encodings,
output styles, locale and C library. Generated code states none of them, so the
same code runs against any server. It takes them as it runs, in one object of
which every member is optional.

A connection asks the server for its settings when it is made, and every
generated query decides its CHECKs, reads its parameters and decodes its values
by what the connection knows. The application may give settings of its own. One
the server reports with another value refuses the connection, and one the
server does not report holds as given. What neither gives is a gap, which the
connection lists with the reason; an application that asks for strict settings
is refused a connection with gaps.

pgsid implements the behaviour of PostgreSQL 18.6. A connection to a server of
another version is made all the same, and what that server cannot tell is a gap
like any other. The connection reports the server's version, which is no
setting: an older or newer one is neither an error nor a gap, however strict
the settings are. Where PostgreSQL itself changed between the two versions, a
result computed outside the server can differ from the server's, and the
application decides whether that matters to it.

A validator, an expression function or a decoder called without a connection
takes the same object from its caller: a connection's own, or one the caller
builds.

An unknown setting never becomes a guess. A result that depends on it is
undecided: the validator lets the write through, PostgreSQL decides, and the
undecided result names the settings it waits on. Results that do not depend on
it (NULLs, errors, branches never taken) stay decided.

Each setting is of a type of its own, whose constructor refuses a value the
setting cannot have, so one setting cannot be given in another's place. The
names below are those of the TypeScript object; Go and Rust write the same
names in their own case.

pgsid keeps the role a query or a write runs as out of its picture: it assumes
that role holds every privilege the statement and its CHECKs need, so no
setting names it.

## Text and collation

- `serverEncoding`: `UTF8`, `SQL_ASCII` or `LATIN1`. Text beyond ASCII is
  decided only when both this and `clientEncoding` are `UTF8`; hashes of such
  text, identifier truncation and XML functions need it too, and no text value
  for a function is made without it.
- `clientEncoding`: `UTF8`. With `serverEncoding` as `UTF8` it decides text
  beyond ASCII; alone it decides text holding a NUL byte after only ASCII.
- `defaultCollation`: the database's default collation, which a column with no
  collation of its own has, by the name of its locale. A name is the C
  library's, such as `C` or `en_US.UTF-8`; `C.UTF-8 (builtin)` and
  `PG_UNICODE_FAST (builtin)` are those of PostgreSQL's builtin provider. The
  order of text is decided where it is that of the characters' code points: under
  `C` and the builtin provider, under any locale of musl, and under `C.UTF-8` of
  glibc from `2.35` on, both of which `regexCharacterProfile` tells. It is so
  under a column's or a `COLLATE` clause's own collation too. JSONB ordering
  also needs `serverEncoding` to be `UTF8`. Another order, or an ICU one, is a
  gap.
- `defaultCtype`: the database's default character type, by the name of its
  locale, written as that of `defaultCollation` is. Case mapping,
  case-insensitive matching and regular expressions read it, as they read a
  column's or a `COLLATE` clause's own. `C` decides them all. A locale of the
  builtin provider decides them by `serverVersion`, and any other by
  `regexCharacterProfile`. Without those, `C.UTF-8` and a builtin locale decide a
  text and a pattern of ASCII, unless under the first the pattern asks for
  `[[:punct:]]`. Every locale glibc has a UTF-8 form of is decided by its own
  rules: in Turkish `upper('i')` is `İ`. musl takes any name, and has one
  character type for all. A regular expression maps an ASCII letter as C does
  under the database's own locale, and as the locale does under an explicit
  collation, which is what PostgreSQL does. Nothing is decided under a name
  glibc has no locale of, or one of an encoding other than UTF-8. An ICU
  character type is a gap.
- `serverVersion`: an integer, the server's `server_version_num`, such as
  `180006`. The builtin provider's character type is that of the server's
  version. Under a major version whose tables pgsid does not have, ASCII alone
  is decided.
- `regexCharacterProfile`: how the server's C library classifies and case-maps
  every code point. `glibc` with its version, such as `glibc 2.41`, gives the
  tables pgsid has of that version, which are those of the GNU release. It has
  every release from `2.26` on that was out when the tables were packed.
  `2.31-debian` is the `2.31` of Debian, which has other tables.
  `musl 1.2` and `musl 1.1` are those of musl's two lines of releases. `glibc`
  or `musl` alone is one whose version is not known, or whose tables are others.
  It decides a text and a pattern of ASCII, by what every version pgsid has
  makes of them in the locale, and so does a version that lacks the locale.
  Either decides an explicit collation too, also in a database whose character
  type is `C` or the builtin provider's, which needs no profile itself. A
  profile captured from the server gives the classes and the mappings of the
  database's own locale: `ranges` is a list of integer triples, of first code
  point, last code point and class mask, covering every code point
  contiguously, and `cases` is a list of triples of code point, lower case and
  upper case, in increasing code point order. A server built for glibc reports
  `glibc`, with the version where PostgreSQL gives that of a collation; a
  version pgsid has no tables of, or one that classes a few telling characters
  otherwise than its tables, is filled in as `glibc`. One built for musl, as
  PGlite is, reports the line of releases its characters tell.
- `maxIdentifierBytes`: an integer from `0` to `2147483647`, the server's
  `max_identifier_length`. Truncation of names and of time zone abbreviations
  uses it. Without it, only names every server keeps alike are decided.
- `quoteAllIdentifiers`: a boolean, the session's `quote_all_identifiers`, used
  by identifier quoting such as `quote_ident` and by the domain names in
  generated error messages.

```ts
await connect(db, {
  defaultCtype: must(defaultCtype('en_US.UTF-8')),
  regexCharacterProfile: must(regexCharacterProfile('glibc 2.41')),
})
```

Go reads the same names with `ParseDefaultCollation`, `ParseDefaultCtype` and
`ParseRegexCharacterProfile`, and Rust with `DefaultCollation::new`,
`DefaultCtype::new` and `RegexCharacterProfile::from_str`.

The settings of a character type decide no order, which `defaultCollation` tells
apart from it. A regular expression whose own
reading turns on the character type stays undecided under any but `C`: one in
expanded syntax that has a character beyond ASCII, or one with such a character
after `{`. The path of a `jsonpath` needs no setting but `serverEncoding`, and
is undecided where its `like_regex` is one of these.

## Input and output styles

- `arrayNulls`: a boolean, the session's `array_nulls`: whether an unquoted
  `NULL` in array text input is SQL NULL.
- `byteaOutput`: `hex` or `escape`, the session's `bytea_output`, for bytea
  text output in casts, containers and JSON.
- `extraFloatDigits`: an integer from `-15` to `3`, the session's
  `extra_float_digits`, for float and geometric text output.
- `timeZone`: a name of at most `255` characters, the session's `TimeZone`,
  read with the time zone data pgsid carries; the server must use matching
  data. It decides conversions between local and absolute times, calendar
  arithmetic, timestamptz output and date and time text input.
- `timeZoneAbbreviations`: `Default`, PostgreSQL's bundled set of the session's
  `timezone_abbreviations`. Date and time text input needs it, with `timeZone`,
  to read any word.
- `dateStyle`: the session's `DateStyle`, of two parts. `format` is `ISO`,
  `SQL`, `Postgres` or `German`, the output format of dates and timestamps.
  `order` is `MDY`, `DMY` or `YMD`, the field order date and time input gives
  short numbers.
- `intervalStyle`: `postgres`, `postgres_verbose`, `sql_standard` or
  `iso_8601`, the session's `IntervalStyle`, for interval text output and the
  sign rule of interval text input.
- `xmlOption`: `document` or `content`, the session's `xmloption`, for XML text
  input. It decides whether a check takes an XML parameter that is content and
  no document.
- `xmlBinary`: `base64` or `hex`, the session's `xmlbinary`, for bytea values
  put into XML.

## Locales

- `timeLocale`: `C`, the session's `lc_time`, for localized month and day names
  (`TM` templates). They are the English ones. A name written in capitals or in
  small letters, and one read in another case than that of `February`, also needs
  `defaultCtype`: in Turkish `APRIL` is no month, and `APRİL` is one. A name
  read with a character beyond ASCII in it, such as that one, is decided where
  the character type's own tables are known, and not where ASCII alone is.
- `numericLocale`: `C`, the session's `lc_numeric`, for `to_char` templates
  using `D` or `G`.
- `moneyLocale`: `C`, the session's `lc_monetary`, for money text and `to_char`
  templates using `S` or `L`. It implies two fraction digits: with any other
  count known, these stay undecided.
- `moneyFractionDigits`: an integer from `0` to `10`, the money type's fraction
  digits, for conversions between money and numeric.

## The server's build

A server reports its byte order only where it can be told from a hash, and its
mathematics only where the build names itself; an application that knows them
gives them.

- `nativeByteOrder`: `little` or `big`, the server machine's byte order, which
  some hash functions expose. Without it a hash is decided only where both
  orders agree. Hashes of a floating NaN stay undecided either way.
- `trigonometry`: `fdlibm`. The server computes float8 trigonometry (`sin`,
  `cos`, `tan`, `cot`, their inverses, `atan2`, the degree variants, and
  circle-to-polygon conversion) with fdlibm kernels.
- `mathLibrary`: `musl`. The server is built against musl. Decides float8
  `exp`, `ln`, `log`, `power`, `cbrt`, the hyperbolic, error and gamma
  functions, trigonometry, numeric logarithms near a rounding boundary, and the
  magnitude of byte-comparison results.
- `identifierInput`: how the server's C library reads the text of an `oid`,
  `xid`, `cid`, `xid8`, `tid` or `oidvector`, of three parts. `binaryPrefix` is whether `0b` begins a
  binary number, as with recent releases of glibc. `bareHexPrefix` is whether
  `0x` with no digit after it is zero, as in PGlite, or an error. `longBits` is
  `64` or `32`, the width of the C type `long`, which decides whether text far
  outside the type's range wraps into it or is refused; an `xid8` is read alike
  with either. A connection learns the parts by asking the server whether it
  accepts one text for each. Without the setting, text that every such library
  reads alike is decided, as any that a server prints is.
- `xpathRecursionLimit`: an integer from `1` to `2147483647`, the recursion
  limit of the server's XPath evaluator (libxml2), which no server reports.
  Without it, XPath nested past a floor every build allows is undecided.
- `xpathPowerOfTenBits`: exactly `632` float8 bit patterns, in strictly
  increasing order: those the server's XPath number parser produces for each
  power of ten it handles, captured from the server, which reports none.
  Without them, XPath numbers with fractions or exponents are undecided.

# Configuration: CHECK settings

Many PostgreSQL results depend on the deployment: its time zone, encodings,
output styles, locale and C library. Generated code learns these settings when
it runs. A connection asks the server for them, checks the ones the application
gives against the answer, and reports those that stay unknown; every generated
query decides its CHECKs and reads its values by them. A validator called
without a connection takes the settings from its caller.

These keys write the same settings as constants, in each target's generated
settings file, for an application to give a connection or a validator. No
generated check, query or expression reads them. A constant is a claim about
every server the code will talk to: a connection given one refuses a server
that reports another value.

An unknown setting never becomes a guess. A result that depends on it is
undecided: the validator lets the write through, PostgreSQL decides, and the
undecided result names the settings it waits on. Results that do not depend on
it (NULLs, errors, branches never taken) stay decided.

pgsid keeps the role a query or a write runs as out of its picture: it assumes
that role holds every privilege the statement and its CHECKs need, so no key
names it.

```yaml
sql:
  codegen:
    checks:
      serverEncoding: UTF8
      clientEncoding: UTF8
      defaultCollation: C
      timeZone: UTC
      dateStyle: { format: ISO, order: MDY }
      intervalStyle: postgres
```

## Keys

### `sql.codegen.checks`

Type: object. Optional.

The declared settings. Every key below is optional. Example: as above.

### `sql.codegen.checks.defaultCollation`

Values: `C`. Optional.

The database's default collation. Text comparison and ordering under it are
computed as C; JSONB ordering also needs `serverEncoding: UTF8`. Example:
`defaultCollation: C`.

### `sql.codegen.checks.defaultCtype`

Values: `C`, `C.UTF-8`. Optional.

The database's default character classification, used by case mapping, case-
insensitive matching and regular expressions. `C.UTF-8` decides characters
beyond ASCII only with `regexCharacterProfile`. Example: `defaultCtype: C`.

### `sql.codegen.checks.regexCharacterProfile`

Type: object of `ranges` and `cases`. Optional.

How the server's C library classifies and case-maps every code point under a
`C.UTF-8` ctype, captured from the server. It has an effect only with
`defaultCtype: C.UTF-8`. Example: `regexCharacterProfile: { ranges: [...], cases: [...] }`.

### `sql.codegen.checks.regexCharacterProfile.ranges`

Type: list of integers from `0` to `0x10FFFF`. Required in this form.

Triples of first code point, last code point and class mask, covering every
code point contiguously. Example: `ranges: [0, 8, 160, ...]`.

### `sql.codegen.checks.regexCharacterProfile.cases`

Type: list of integers from `0` to `0x10FFFF`. Required in this form.

Triples of code point, lower case and upper case, in increasing code point
order. Example: `cases: [65, 97, 65, ...]`.

### `sql.codegen.checks.serverEncoding`

Values: `UTF8`, `SQL_ASCII`, `LATIN1`. Optional.

The server encoding. Text beyond ASCII is decided only when both this and
`clientEncoding` are `UTF8`; hashes of such text, identifier truncation and
XML functions need it too. Example: `serverEncoding: UTF8`.

### `sql.codegen.checks.nativeByteOrder`

Values: `little`, `big`. Optional.

The server machine's byte order, which some hash functions expose. Without it a
hash is decided only where both orders agree. Hashes of a floating NaN stay
undecided either way. Example: `nativeByteOrder: little`.

### `sql.codegen.checks.maxIdentifierBytes`

Type: integer from `0` to `2147483647`. Optional.

The server's `max_identifier_length`. Truncation of names and of time zone
abbreviations uses it. Without it, only names every server keeps alike are
decided. Example: `maxIdentifierBytes: 63`.

### `sql.codegen.checks.trigonometry`

Values: `fdlibm`. Optional.

The server computes float8 trigonometry (`sin`, `cos`, `tan`, `cot`, their
inverses, `atan2`, the degree variants, and circle-to-polygon conversion) with
fdlibm kernels. Example: `trigonometry: fdlibm`.

### `sql.codegen.checks.mathLibrary`

Values: `musl`. Optional.

The server is built against musl. Decides float8 `exp`, `ln`, `log`, `power`,
`cbrt`, the hyperbolic, error and gamma functions, trigonometry, numeric
logarithms near a rounding boundary, and the magnitude of byte-comparison
results. Example: `mathLibrary: musl`.

### `sql.codegen.checks.arrayNulls`

Type: boolean. Optional.

The session's `array_nulls`: whether an unquoted `NULL` in array text input is
SQL NULL. Example: `arrayNulls: true`.

### `sql.codegen.checks.quoteAllIdentifiers`

Type: boolean. Optional.

The session's `quote_all_identifiers`, used by identifier quoting such as
`quote_ident` and by the domain names in generated error messages. Example:
`quoteAllIdentifiers: false`.

### `sql.codegen.checks.byteaOutput`

Values: `hex`, `escape`. Optional.

The session's `bytea_output`, for bytea text output in casts, containers and
JSON. Example: `byteaOutput: hex`.

### `sql.codegen.checks.timeZoneAbbreviations`

Values: `Default`. Optional.

The session's `timezone_abbreviations` is PostgreSQL's bundled Default set.
Date and time text input needs it, with `timeZone`, to read any word.
Example: `timeZoneAbbreviations: Default`.

### `sql.codegen.checks.timeZone`

Type: string of at most `255` characters. Optional.

The session's `TimeZone`, read with the time zone data bundled in the
generated code; the server must use matching data. It decides conversions
between local and absolute times, calendar arithmetic, timestamptz output and
date and time text input. Example: `timeZone: Europe/Berlin`.

### `sql.codegen.checks.intervalStyle`

Values: `postgres`, `postgres_verbose`, `sql_standard`, `iso_8601`. Optional.

The session's `IntervalStyle`, for interval text output and the sign rule of
interval text input. Example: `intervalStyle: postgres`.

### `sql.codegen.checks.dateStyle`

Type: object of `format` and `order`. Optional.

The session's `DateStyle`. Example: `dateStyle: { format: ISO, order: MDY }`.

### `sql.codegen.checks.dateStyle.format`

Values: `ISO`, `SQL`, `Postgres`, `German`. Required in this form.

The output format of dates and timestamps. Example: `format: ISO`.

### `sql.codegen.checks.dateStyle.order`

Values: `MDY`, `DMY`, `YMD`. Required in this form.

The field order date and time input gives short numbers. Example: `order: DMY`.

### `sql.codegen.checks.xmlOption`

Values: `document`, `content`. Optional.

The session's `xmloption`, for XML text input. Example: `xmlOption: content`.

### `sql.codegen.checks.xmlBinary`

Values: `base64`, `hex`. Optional.

The session's `xmlbinary`, for bytea values put into XML. Example:
`xmlBinary: base64`.

### `sql.codegen.checks.timeLocale`

Values: `C`. Optional.

The session's `lc_time`, for localized month and day names (`TM` templates).
Example: `timeLocale: C`.

### `sql.codegen.checks.moneyLocale`

Values: `C`. Optional.

The session's `lc_monetary`, for money text and `to_char` templates using `S`
or `L`. It implies two fraction digits. Example: `moneyLocale: C`.

### `sql.codegen.checks.numericLocale`

Values: `C`. Optional.

The session's `lc_numeric`, for `to_char` templates using `D` or `G`. Example:
`numericLocale: C`.

### `sql.codegen.checks.moneyFractionDigits`

Type: integer from `0` to `10`. Optional.

The money type's fraction digits, for conversions between money and numeric.
With `moneyLocale: C` it must be 2 or absent. Example: `moneyFractionDigits: 2`.

### `sql.codegen.checks.extraFloatDigits`

Type: integer from `-15` to `3`. Optional.

The session's `extra_float_digits`, for float and geometric text output.
Example: `extraFloatDigits: 1`.

### `sql.codegen.checks.xpathRecursionLimit`

Type: integer from `1` to `2147483647`. Optional.

The recursion limit of the server's XPath evaluator (libxml2). Without it,
XPath nested past a floor every build allows is undecided. Example:
`xpathRecursionLimit: 5000`.

### `sql.codegen.checks.xpathPowerOfTenBits`

Type: list of exactly `632` hexadecimal float8 words. Optional.

The bit patterns the server's XPath number parser produces for each power of
ten it handles, captured from the server, in strictly increasing order. Without
it, XPath numbers with fractions or exponents are undecided. Example:
`xpathPowerOfTenBits: ['0000000000000002', ...]`.

### `sql.codegen.checks.clientEncoding`

Values: `UTF8`. Optional.

The session's `client_encoding`. With `serverEncoding: UTF8` it decides text
beyond ASCII; alone it decides text holding a NUL byte after only ASCII.
Example: `clientEncoding: UTF8`.

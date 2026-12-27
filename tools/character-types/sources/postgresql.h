// The functions PostgreSQL's builtin provider calls, compiled from a release: the locale decides
// whether a class has only what POSIX allows and whether one character can become several.
#include "postgres.h"

#include "common/unicode_case.h"
#include "common/unicode_category.h"
#include "mb/pg_wchar.h"

static bool full;

static void select_locale(const char *name) { full = strcmp(name, "PG_UNICODE_FAST") == 0; }

#define pg_wc_digit(c) pg_u_isdigit(c, !full)
#define pg_wc_alpha(c) pg_u_isalpha(c)
#define pg_wc_upper(c) pg_u_isupper(c)
#define pg_wc_space(c) pg_u_isspace(c)
#define pg_wc_alnum(c) pg_u_isalnum(c, !full)
#define pg_wc_graph(c) pg_u_isgraph(c)
#define pg_wc_lower(c) pg_u_islower(c)
#define pg_wc_print(c) pg_u_isprint(c)
#define pg_wc_punct(c) pg_u_ispunct(c, !full)
#define IS(class, c) pg_wc_##class(c)
#define LOWER(c) unicode_lowercase_simple(c)
#define UPPER(c) unicode_uppercase_simple(c)

#ifdef STRINGS
#define TEXT_CASES

// One boundary, at the start of the text.
static size_t whole(void *state) {
  size_t *offset = state, last = *offset;
  *offset = 1 << 20;
  return last;
}

// The text in lower, title, upper or folded case.
static void mapped(const char *text, int kind, char *out, size_t size) {
  size_t length = strlen(text), start = 0;
  if (kind == 0) unicode_strlower(out, size, text, length, full);
  // A locale that maps one character to one has no title case of its own.
  if (kind == 1 && full) unicode_strtitle(out, size, text, length, full, whole, &start);
  if (kind == 1 && !full) unicode_strupper(out, size, text, length, full);
  if (kind == 2) unicode_strupper(out, size, text, length, full);
  if (kind == 3) unicode_strfold(out, size, text, length, full);
}
#endif

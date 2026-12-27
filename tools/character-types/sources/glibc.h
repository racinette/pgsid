// The functions of the C library at hand, in a locale compiled for it.
#include <locale.h>
#include <stdlib.h>
#include <wctype.h>

static locale_t held;

static void select_locale(const char *name) {
  if (held) freelocale(held);
  held = newlocale(LC_CTYPE_MASK, name, 0);
  if (!held) {
    fprintf(stderr, "no locale %s\n", name);
    exit(1);
  }
}

#define IS(class, c) isw##class##_l(c, held)
#define LOWER(c) towlower_l(c, held)
#define UPPER(c) towupper_l(c, held)

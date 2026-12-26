// measure <source> <locale>...: the character classes and case mappings that PostgreSQL asks a glibc
// for in the first locale, in runs, and which of the locales have the same ones.
#define _GNU_SOURCE
#include <gnu/libc-version.h>
#include <locale.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wctype.h>

#define POINTS 0x110000
typedef struct {
  unsigned short classes[POINTS];
  unsigned lower[POINTS], upper[POINTS];
} Table;

static void read_locale(Table *table, const char *name) {
  locale_t held = newlocale(LC_CTYPE_MASK, name, 0);
  if (!held) {
    fprintf(stderr, "no locale %s\n", name);
    exit(1);
  }
  memset(table, 0, sizeof *table);
  for (unsigned c = 1; c < POINTS; c++) {
    table->lower[c] = table->upper[c] = c;
    if (c >= 0xD800 && c < 0xE000) continue;
    int classes[] = {iswdigit_l(c, held), iswalpha_l(c, held), iswupper_l(c, held),
                     iswspace_l(c, held), iswalnum_l(c, held), iswgraph_l(c, held),
                     iswlower_l(c, held), iswprint_l(c, held), iswpunct_l(c, held)};
    for (int bit = 0; bit < 9; bit++) table->classes[c] |= !!classes[bit] << bit;
    table->lower[c] = towlower_l(c, held);
    table->upper[c] = towupper_l(c, held);
  }
  freelocale(held);
}

static int alike(const Table *a, const Table *b, unsigned from, unsigned to) {
  for (unsigned c = from; c < to; c++)
    if (a->classes[c] != b->classes[c] || a->lower[c] != b->lower[c] || a->upper[c] != b->upper[c])
      return 0;
  return 1;
}

int main(int argc, char **argv) {
  static Table first, other;
  static const char *const kinds[] = {"alike", "ascii", "other"};
  char *found = calloc(argc, 1);
  read_locale(&first, argv[2]);
  for (int a = 2; a < argc; a++) {
    read_locale(&other, argv[a]);
    found[a] = !alike(&first, &other, 0, 128) ? 2 : !alike(&first, &other, 128, POINTS);
  }
  printf("library %s\nsource %s\n", gnu_get_libc_version(), argv[1]);
  for (int kind = 0; kind < 3; kind++) {
    printf("%s", kinds[kind]);
    for (int a = 2; a < argc; a++)
      if (found[a] == kind) printf(" %s", argv[a]);
    printf("\n");
  }
  printf("classes\n");
  for (unsigned c = 0, start = 0; c < POINTS; c++)
    if (c + 1 == POINTS || first.classes[c + 1] != first.classes[c]) {
      printf("%x %x %x\n", start, c, first.classes[c]);
      start = c + 1;
    }
  printf("cases\n");
  for (unsigned c = 1; c < POINTS; c++)
    if (first.lower[c] != c || first.upper[c] != c)
      printf("%x %x %x\n", c, first.lower[c], first.upper[c]);
}

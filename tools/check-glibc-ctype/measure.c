// measure <locale>...: the character classes and case mappings that PostgreSQL asks a glibc for, as
// the table most of the locales share, and then each other table as its differences from that one,
// with the locales that have it.
#define _GNU_SOURCE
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

// The runs of characters in the same classes and the characters with another case; of a table with a
// base, only where it differs from that.
static void print_table(const Table *table, const Table *base) {
  printf("classes\n");
  for (unsigned c = 0, start = 0; c < POINTS; c++) {
    int differs = !base || table->classes[c] != base->classes[c];
    int ends = c + 1 == POINTS || table->classes[c + 1] != table->classes[c] ||
               (base && (table->classes[c + 1] != base->classes[c + 1]) != differs);
    if (!ends) continue;
    if (differs) printf("%x %x %x\n", start, c, table->classes[c]);
    start = c + 1;
  }
  printf("cases\n");
  for (unsigned c = 1; c < POINTS; c++)
    if (base ? table->lower[c] != base->lower[c] || table->upper[c] != base->upper[c]
             : table->lower[c] != c || table->upper[c] != c)
      printf("%x %x %x\n", c, table->lower[c], table->upper[c]);
}

int main(int argc, char **argv) {
  Table **tables = calloc(argc, sizeof *tables), *next = malloc(sizeof *next);
  int *of = calloc(argc, sizeof *of), *shared = calloc(argc, sizeof *shared), count = 0, common = 0;
  for (int a = 1; a < argc; a++) {
    read_locale(next, argv[a]);
    int t = 0;
    while (t < count && memcmp(tables[t], next, sizeof *next)) t++;
    if (t == count) {
      tables[count++] = next;
      next = malloc(sizeof *next);
    }
    of[a] = t;
    if (++shared[t] > shared[common]) common = t;
  }
  for (int turn = 0; turn < count; turn++) {
    int t = turn == 0 ? common : turn <= common ? turn - 1 : turn;
    printf("locales");
    for (int a = 1; a < argc; a++)
      if (of[a] == t) printf(" %s", argv[a]);
    printf("\n");
    print_table(tables[t], turn == 0 ? 0 : tables[common]);
  }
}

// measure <locale>...: the character classes and case mappings that PostgreSQL asks a source for, as
// the table most of the locales share, and then each other table as its differences from that one,
// with the locales that have it. SOURCE is the file that names the source's functions.
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include SOURCE

#define POINTS 0x110000
typedef struct {
  unsigned short classes[POINTS];
  unsigned lower[POINTS], upper[POINTS];
} Table;

static void read_locale(Table *table, const char *name) {
  select_locale(name);
  memset(table, 0, sizeof *table);
  for (unsigned c = 1; c < POINTS; c++) {
    table->lower[c] = table->upper[c] = c;
    if (c >= 0xD800 && c < 0xE000) continue;
    int classes[] = {!!IS(digit, c), !!IS(alpha, c), !!IS(upper, c), !!IS(space, c), !!IS(alnum, c),
                     !!IS(graph, c), !!IS(lower, c), !!IS(print, c), !!IS(punct, c)};
    for (int bit = 0; bit < 9; bit++) table->classes[c] |= classes[bit] << bit;
    table->lower[c] = LOWER(c);
    table->upper[c] = UPPER(c);
  }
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

#ifdef TEXT_CASES
static void print_text(const char *text) {
  const unsigned char *at = (const unsigned char *)text;
  for (const char *between = " "; *at; at += unicode_utf8len(utf8_to_unicode(at)), between = ",")
    printf("%s%x", between, utf8_to_unicode(at));
}

// The characters whose lower, title, upper and folded case, as texts, are not the lower case, the
// upper case twice and the lower case again of the table.
static void print_strings(const Table *table) {
  printf("strings\n");
  for (unsigned c = 1; c < POINTS; c++) {
    if (c >= 0xD800 && c < 0xE000) continue;
    unsigned plain[] = {table->lower[c], table->upper[c], table->upper[c], table->lower[c]};
    char texts[4][64], text[8] = "", expected[8];
    unicode_to_utf8(c, (unsigned char *)text);
    int differs = 0;
    for (int kind = 0; kind < 4; kind++) {
      memset(expected, 0, sizeof expected);
      unicode_to_utf8(plain[kind], (unsigned char *)expected);
      mapped(text, kind, texts[kind], sizeof texts[kind]);
      differs |= strcmp(texts[kind], expected) != 0;
    }
    if (!differs) continue;
    printf("%x", c);
    for (int kind = 0; kind < 4; kind++) print_text(texts[kind]);
    printf("\n");
  }
}

// What a character is mapped to at the end of a word, where that is not what it is mapped to alone:
// the case, and the characters.
static void print_final(void) {
  printf("final\n");
  for (unsigned c = 1; c < POINTS; c++) {
    if (c >= 0xD800 && c < 0xE000) continue;
    for (int kind = 0; kind < 4; kind++) {
      char text[16] = "a", after[64], alone[64], first[64];
      unicode_to_utf8(c, (unsigned char *)text + 1);
      mapped(text, kind, after, sizeof after);
      mapped(text + 1, kind == 1 ? 0 : kind, alone, sizeof alone);
      mapped("a", kind, first, sizeof first);
      if (strcmp(after + strlen(first), alone) == 0) continue;
      printf("%x %d", c, kind);
      print_text(after + strlen(first));
      printf("\n");
    }
  }
}

// The runs of characters that decide where a word ends: those passed over, and those that have a
// case beside the ones the table maps to another.
static void print_property(const char *name, bool (*has)(pg_wchar), const Table *without) {
  printf("%s\n", name);
  for (unsigned c = 1, start = 0; c <= POINTS; c++) {
    int in = c < POINTS && has(c) &&
             (!without || (without->lower[c] == c && without->upper[c] == c));
    if (in && !start) start = c;
    if (!in && start) {
      printf("%x %x\n", start, c - 1);
      start = 0;
    }
  }
}

static void print_texts(const Table *table) {
  print_strings(table);
  if (!full) return;
  print_final();
  print_property("ignorable", pg_u_prop_case_ignorable, 0);
  print_property("cased", pg_u_prop_cased, table);
  // Whether a word that has nothing before it but characters passed over has begun.
  char lowered[16];
  mapped(".\u03a3", 0, lowered, sizeof lowered);
  printf("begun %d\n", strcmp(lowered, ".\u03c2") == 0);
}
#endif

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
#ifdef TEXT_CASES
    for (int a = 1; a < argc; a++)
      if (of[a] == t) {
        select_locale(argv[a]);
        print_texts(tables[t]);
        break;
      }
#endif
  }
}

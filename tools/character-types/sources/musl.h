// musl's own functions, which read no locale. They are compiled under names of their own.
#include <wctype.h>

#define DECLARE(name) int musl_##name(wint_t);
DECLARE(iswdigit) DECLARE(iswalpha) DECLARE(iswupper) DECLARE(iswspace) DECLARE(iswalnum)
DECLARE(iswgraph) DECLARE(iswlower) DECLARE(iswprint) DECLARE(iswpunct)
wint_t musl_towlower(wint_t);
wint_t musl_towupper(wint_t);

static void select_locale(const char *name) { (void)name; }

#define IS(class, c) musl_isw##class(c)
#define LOWER(c) musl_towlower(c)
#define UPPER(c) musl_towupper(c)

// UTF-8, as PostgreSQL's Unicode sources read and write it.
#ifndef PG_WCHAR_H
#define PG_WCHAR_H
#include "postgres.h"

static inline int unicode_utf8len(pg_wchar c) {
  return c <= 0x7F ? 1 : c <= 0x7FF ? 2 : c <= 0xFFFF ? 3 : 4;
}

static inline pg_wchar utf8_to_unicode(const unsigned char *c) {
  if ((*c & 0x80) == 0) return c[0];
  if ((*c & 0xe0) == 0xc0) return (c[0] & 0x1f) << 6 | (c[1] & 0x3f);
  if ((*c & 0xf0) == 0xe0) return (c[0] & 0x0f) << 12 | (c[1] & 0x3f) << 6 | (c[2] & 0x3f);
  return (c[0] & 0x07) << 18 | (c[1] & 0x3f) << 12 | (c[2] & 0x3f) << 6 | (c[3] & 0x3f);
}

static inline unsigned char *unicode_to_utf8(pg_wchar c, unsigned char *out) {
  int length = unicode_utf8len(c);
  if (length == 1) {
    out[0] = c;
    return out;
  }
  for (int at = length - 1; at > 0; at--, c >>= 6) out[at] = 0x80 | (c & 0x3f);
  out[0] = (length == 2 ? 0xc0 : length == 3 ? 0xe0 : 0xf0) | c;
  return out;
}
#endif

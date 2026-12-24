// Whether every C library's strtoul reads an identifier's text, or each of a vector's, alike: plain
// decimal numbers, which is how the server prints one, and any text without a base's prefix or a
// number near the end of 32 bits.
export const identifierReadAlike = (text: string, vector = false): boolean =>
  (vector ? /^[0-9]{1,19}(?: [0-9]{1,19})*$/u : /^[0-9]{1,19}$/u).test(text) ||
  !/0[bx]|[0-9]{10}/iu.test(text)

// The same of a tid's text, whose two numbers are decimal: a prefix is none, and the width of a long
// tells only the reading of a number near the end of 32 bits or behind a minus sign.
export const tidReadAlike = (text: string): boolean => !/-|[0-9]{10}/u.test(text)

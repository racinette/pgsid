// Whether every C library's strtoul reads an identifier's text, or each of a vector's, alike: plain
// decimal numbers, which is how the server prints one, and any text without a base's prefix or a
// number near the end of 32 bits.
export const identifierReadAlike = (text: string, vector = false): boolean =>
  (vector ? /^[0-9]{1,19}(?: [0-9]{1,19})*$/u : /^[0-9]{1,19}$/u).test(text) ||
  !/0[bx]|[0-9]{10}/iu.test(text)

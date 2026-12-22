export const oidInputForms: string[] = [
  '0',
  '1',
  '4294967295',
  '-1',
  '-2147483648',
  '-0',
  '+4294967295',
  ' 12\t',
  '012',
  '0777',
  '0xFF',
  '0Xff',
  '-0x80000000',
  '',
  ' ',
  '0o77',
  '1_000',
  '0xff_ff',
  '1a',
  '-2147483649x',
  '-4294967295x',
  '08',
  '+ 1',
  '4294967296',
  '-4294967296',
  '-9223372036854775808',
  '-18446744069414584320',
  '-18446744073709551616',
  '18446744071562067967',
  '18446744073709551616',
  '18446744073709551616x',
  '99999999999999999999999999',
]
// How PostgreSQL 18.1 on x86-64 glibc reads an identifier's text, as its checks are told.
export const oidServerSettings = {
  identifierInput: { binaryPrefix: true, bareHexPrefix: false, longBits: 64 },
} as const
// The forms PGlite reads otherwise than PostgreSQL 18.1 on x86-64 glibc, whose strtoul reads a
// 0b prefix and whose unsigned long is 64 bits wide, each with that server's answer: the value's
// wire form in hexadecimal, or the SQLSTATE refusing it.
export const oidServerForms: Record<string, { wire: string } | { code: string }> = {
  '-2147483649': { code: '22003' },
  '-4294967295': { code: '22003' },
  '0b101': { wire: '00000005' },
  '0x': { code: '22P02' },
  '4294967296x': { code: '22P02' },
  '-18446744069414584321': { wire: 'ffffffff' },
  '-18446744073709551615': { wire: '00000001' },
  '18446744071562067968': { wire: '80000000' },
  '18446744073709551614': { wire: 'fffffffe' },
  '18446744073709551615': { wire: 'ffffffff' },
}

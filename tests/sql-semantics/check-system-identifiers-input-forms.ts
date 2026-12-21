import { oidInputForms, oidServerForms } from './check-oid-input-forms.js'
export const identifier32InputForms = oidInputForms
export const identifier32ServerForms = oidServerForms
export const xid8InputForms = [
  ...oidInputForms,
  '9223372036854775807',
  '9223372036854775808',
  '18446744071562067968',
  '18446744073709551614',
  '18446744073709551615',
  '18446744073709551616',
  '-2147483649',
  '-4294967295',
  '-18446744069414584321',
  '-18446744073709551615',
  '0xFFFFFFFFFFFFFFFF',
  '4294967296x',
]
// As for the 32-bit identifiers, the forms PGlite reads otherwise than PostgreSQL 18.1 on x86-64
// glibc, with that server's answer.
export const xid8ServerForms: Record<string, { wire: string } | { code: string }> = {
  '0x': { code: '22P02' },
  '0b101': { wire: '0000000000000005' },
}

import { expect, it } from 'vitest'
import { plpgsqlParser } from '../../../src/plpgsql/parser.js'
import { scanSql } from '../../../src/sql-scanner.js'

const PLAIN = `CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS 'BEGIN RETURN 1; END'`
// The parser reads the body of a function in the server's own form as one of its language, and aborts.
const ABORTS = `CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; END`

it('a statement that aborts the parser spoils neither the next parser nor the scanner', async () => {
  const first = await plpgsqlParser()
  expect(first.parse(PLAIN)).not.toBeNull()
  expect(first.parse(ABORTS)).toBeNull()
  expect(first.parse(PLAIN)).toBeNull()

  expect(await scanSql('SELECT 1')).toMatchObject({ tokens: [{ text: 'SELECT' }, { text: '1' }] })
  const next = await plpgsqlParser()
  expect(next.parse(PLAIN)).not.toBeNull()
  expect(next.scan('SELECT 1')?.map(({ text }) => text)).toEqual(['SELECT', '1'])
})

it('a body that is not PL/pgSQL is refused and the parser goes on', async () => {
  const parser = await plpgsqlParser()
  expect(
    parser.parse(`CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS 'BEGIN IF; END'`),
  ).toBeNull()
  expect(parser.parse(PLAIN)).not.toBeNull()
})

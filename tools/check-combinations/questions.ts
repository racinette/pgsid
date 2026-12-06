import type { PGlite } from '@electric-sql/pglite'
import { literal } from './catalog.js'

// What the server gave: a value as text, NULL, or the SQLSTATE it raised.
export type Answer =
  | { readonly kind: 'value'; readonly text: string }
  | { readonly kind: 'null' }
  | { readonly kind: 'error'; readonly code: string }
  // Not asked: what it would write is past what either side is given room for.
  | { readonly kind: 'large' }

// A column of `given`, with the text its value has in each row.
export type Column = {
  readonly name: string
  readonly spelled: string
  readonly texts: readonly (string | null)[]
  // Where the column holds a value of another type, which its texts are of: that type, and the
  // column's value of a constant of it.
  readonly holds?: { readonly spelled: string; readonly value: (constant: string) => string }
}

export const constantOf = (column: Column, row: number): string => {
  const text = column.texts[row] ?? null
  const constant = `${text === null ? 'NULL' : literal(text)}::${column.holds?.spelled ?? column.spelled}`
  return column.holds === undefined ? constant : column.holds.value(constant)
}

// The columns as a table, a row for each of their texts; `rows` is none where only the types of
// expressions over the columns are asked.
export async function createGiven(
  pg: PGlite,
  columns: readonly Column[],
  rows: number,
): Promise<void> {
  const definitions = columns.map((column) => `,${column.name} ${column.spelled}`).join('')
  await pg.exec(`DROP TABLE IF EXISTS given CASCADE; CREATE TABLE given(id int4${definitions})`)
  for (let row = 0; row < rows; row++)
    await pg.exec(
      `INSERT INTO given VALUES (${[row, ...columns.map((column) => constantOf(column, row))].join(',')})`,
    )
}

// The server's side of a batch, in one statement for all of its expressions, an error being the
// answer of its own row. An expression is asked over every row at once, and row by row in one
// function where that raises: over the columns there too, since a variable's value is a constant to
// the planner. An answer says what it is by its first letter.
export const questionFunctions = `
  CREATE FUNCTION over_rows(expressions text[], large text[]) RETURNS jsonb LANGUAGE plpgsql AS $body$
  DECLARE result jsonb := '[]'; part jsonb; expression text;
  BEGIN
    FOR at IN 1..cardinality(expressions) LOOP
      expression := format('CASE WHEN %s THEN ''b'' ELSE coalesce(''v''||(%s),''n'') END',
                           large[at], expressions[at]);
      BEGIN
        EXECUTE format('SELECT jsonb_agg(%s ORDER BY id) FROM given r', expression) INTO part;
      EXCEPTION WHEN OTHERS THEN
        BEGIN
          -- What the server does not take at all, it refuses before it plans or runs anything.
          EXECUTE format('PREPARE asked AS SELECT %s FROM given r', expression);
          DEALLOCATE asked;
          EXECUTE format('DO $do$ DECLARE row int4; a text; o jsonb := ''[]''; BEGIN
            FOR row IN SELECT id FROM given ORDER BY id LOOP
              BEGIN SELECT %s INTO STRICT a FROM given r WHERE r.id=row; o := o||to_jsonb(a);
              EXCEPTION WHEN OTHERS THEN o := o||to_jsonb(''e''||SQLSTATE); END;
            END LOOP; PERFORM set_config(''asked.rows'',o::text,false); END $do$', expression);
          part := current_setting('asked.rows')::jsonb;
        EXCEPTION WHEN OTHERS THEN part := to_jsonb('r'||SQLSTATE);
        END;
      END;
      result := result||jsonb_build_array(part);
    END LOOP;
    RETURN result;
  END $body$;
  CREATE FUNCTION alone(expressions text[]) RETURNS jsonb LANGUAGE plpgsql AS $body$
  DECLARE result jsonb := '[]'; a text; expression text;
  BEGIN
    FOREACH expression IN ARRAY expressions LOOP
      BEGIN
        EXECUTE format('SELECT coalesce(''v''||(%s),''n'')', expression) INTO a;
        result := result||to_jsonb(a);
      EXCEPTION WHEN OTHERS THEN result := result||to_jsonb('e'||SQLSTATE);
      END;
    END LOOP;
    RETURN result;
  END $body$;
  CREATE FUNCTION type_of(expressions text[]) RETURNS jsonb LANGUAGE plpgsql AS $body$
  DECLARE result jsonb := '[]'; t oid; expression text;
  BEGIN
    FOREACH expression IN ARRAY expressions LOOP
      BEGIN
        EXECUTE format('SELECT pg_typeof((SELECT (%s) FROM given r WHERE false))', expression) INTO t;
        result := result||to_jsonb(t::oid::int8);
      EXCEPTION WHEN OTHERS THEN result := result||to_jsonb(SQLSTATE);
      END;
    END LOOP;
    RETURN result;
  END $body$;`

const decoded = (text: string): Answer => {
  if (text === 'n') return { kind: 'null' }
  if (text === 'b') return { kind: 'large' }
  return text.startsWith('v')
    ? { kind: 'value', text: text.slice(1) }
    : { kind: 'error', code: text.slice(1) }
}

async function asked(
  pg: PGlite,
  name: string,
  ...lists: readonly (readonly string[])[]
): Promise<unknown[]> {
  const { rows } = await pg.query<{ answer: unknown[] }>(
    `SELECT ${name}(${lists.map((_, at) => `$${at + 1}::text[]`).join(',')}) answer`,
    [...lists],
  )
  return rows[0]!.answer
}

// The answers over every row of `given`, named `r`, but for the rows its `large` condition holds
// in; a SQLSTATE alone where the server does not take the expression at all.
export const askRows = async (
  pg: PGlite,
  expressions: readonly { readonly sql: string; readonly large: string }[],
): Promise<(readonly Answer[] | string)[]> =>
  (
    await asked(
      pg,
      'over_rows',
      expressions.map((item) => item.sql),
      expressions.map((item) => item.large),
    )
  ).map((item) =>
    Array.isArray(item) ? (item as string[]).map(decoded) : (item as string).slice(1),
  )

export const askAlone = async (pg: PGlite, expressions: readonly string[]): Promise<Answer[]> =>
  (await asked(pg, 'alone', expressions)).map((item) => decoded(item as string))

// The type of each expression over `given`, or the SQLSTATE the server refuses it with.
export const askTypes = async (
  pg: PGlite,
  expressions: readonly string[],
): Promise<(number | string)[]> => (await asked(pg, 'type_of', expressions)) as (number | string)[]

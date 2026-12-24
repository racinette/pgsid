/** A schema with arrays of every kind of element a project declares. */
export const arraySchema = `CREATE TYPE level AS ENUM ('low', 'mid', 'high', 'a "b"');
CREATE DOMAIN positive AS integer CONSTRAINT above CHECK (VALUE > 0);
CREATE DOMAIN digit AS positive NOT NULL CONSTRAINT below CHECK (VALUE < 10);
CREATE DOMAIN held AS integer NOT NULL;
CREATE DOMAIN size AS text CHECK (VALUE IN ('small', 'large'));
CREATE DOMAIN little AS size CHECK (length(VALUE) < 9);
CREATE DOMAIN label AS text COLLATE "C" CHECK (VALUE <> '');
CREATE DOMAIN corner AS box;
CREATE DOMAIN tags AS text[] COLLATE "C";
CREATE TYPE pair AS (n digit, "a word" text, words text[] COLLATE "C");
CREATE TYPE span AS RANGE (subtype = numeric);
CREATE TABLE grids (id integer PRIMARY KEY, one integer[], two integer[], either integer[], cube text[]);
CREATE TABLE things (
  id integer PRIMARY KEY, levels level[], digits digit[], sizes size[], labels label[], corners corner[],
  tag tags, pairs pair[], spans span[], multi int4multirange[], names name[], padded char(3)[],
  dates date[], documents jsonb[], numbers numeric[]
);
CREATE TABLE bounded (
  id integer PRIMARY KEY, counts integer[] CONSTRAINT low CHECK (array_lower(counts, 1) = 0),
  words varchar(3)[] COLLATE "C" CONSTRAINT short CHECK (words[1] < 'c' AND cardinality(words) < 3),
  level positive[]
);
`
export const thingColumns =
  'levels, digits, sizes, labels, corners, tag, pairs, spans, multi, names, padded, dates, documents, numbers'
export const arrayQueries = `-- name: Bound :exec
INSERT INTO bounded (id, counts, words, level) VALUES (@id, @counts, @words, @level);
-- name: Grid :one
SELECT two, either, cube, string_to_array(cube[1][1][1], ',') AS computed FROM grids WHERE id = @id;
-- name: Regrid :exec
UPDATE grids SET either = @either, two = @two WHERE id = @id;
`

/** The dimensions its columns declare, in a target of a configuration. */
export const arrayMappings = `      mappings:
        column:
          public.grids.two: { dimensions: 2 }
          public.grids.either: { dimensions: [1, 2] }
          public.grids.cube: { dimensions: 3 }
`

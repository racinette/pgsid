-- @null-groups none
-- @param-rejections none
-- pg_catalog is searched IMPLICITLY and FIRST (adversarial-3 finding 6).
-- Every builtin table in the engine was documented the other way round —
-- "consulted only where the user catalog has no candidate, so a user
-- function of the same name still wins" — and PostgreSQL's rule is the
-- opposite: unless the path names pg_catalog, a builtin with an identical
-- signature HIDES the user function. `public.min_scale(numeric)` and
-- `public.to_number(text, text)` exist in this schema and return the NOT
-- NULL domain non_empty_text; the engine read them as the single candidate
-- and claimed notNull, while both calls below return NULL, from
-- pg_catalog's (`pg_typeof` is `integer` for the first — measured).
-- Both rows enter one pool, and selection runs the way PostgreSQL's does:
-- the user row is hidden by the identical pg_catalog signature earlier on
-- the path, so `min_scale` is computed as pg_catalog's and its NULL is
-- claimed outright. `to_number` is resolved the same way and claims only
-- what the walk knows of it.
--
-- builtin-name-collision-elimination.sql pins the other half: a collision at
-- DIFFERENT argument types, where elimination separates the rows and the
-- builtin keeps its precision outright.
--
-- The QUALIFIED spelling is the control and keeps its precision: it names the
-- user's function, which is what then runs, and the walk reads that function's
-- own body rather than any table.
SELECT
  min_scale('NaN'::numeric) AS shadowed,          -- @alwaysNull
  to_number('', '') AS shadowed2,                 -- @nullable
  public.min_scale('NaN'::numeric) AS qualified   -- @notNull

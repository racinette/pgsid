-- @null-groups none
-- @param-rejections none
-- A CLOSED set-returning call is NOT counted ahead of execution.
--
-- The lockstep padding expands `ROWS FROM` arms to the longest one's row count
-- and NULL-pads the rest, so an arm survives on its MINIMUM and pads the others
-- on their MAXIMUM. `armRowBounds` can count two shapes on its own — a call
-- returning one value, and `generate_series` over constant integer bounds — and
-- everything else is UNBOUNDED, which both fails to survive and pads everyone
-- else. `jsonb_path_query('[1]'::jsonb, '$[*]')` is one row, but no arithmetic
-- on constants says so, and the expression evaluator computes values, not row
-- sets, so the count is unknown.
--
-- `kept` and `empty_kept` are what a count would buy: their jsonpath arms emit
-- one row and none, so `dom_lenient`'s NOT NULL domain would survive. Unknown
-- counts pad it instead, and both columns stay nullable.
--
-- `padded` is three rows against one, so the domain arm IS padded on rows 2
-- and 3 and PostgreSQL returns NULL there. `empty_match` is the jsonpath column
-- beside a zero-row match, which goes NULL.
-- @unwitnessable 0: the jsonpath arm emits exactly one row, so the domain arm
--   is never padded; the nullable word is the engine's unknown row count.
-- @unwitnessable 2: the jsonpath arm emits no row, so the one-row domain arm is
--   the longest and is never padded; the nullable word is the engine's
--   unknown row count.
SELECT
  a.dom_lenient          AS kept,        -- @nullable
  b.dom_lenient          AS padded,      -- @nullable
  c.dom_lenient          AS empty_kept,  -- @nullable
  c.jsonb_path_query     AS empty_match  -- @nullable
FROM ROWS FROM (dom_lenient('a'), jsonb_path_query('[1]'::jsonb, '$[*]')) a,
     ROWS FROM (dom_lenient('a'), jsonb_path_query('[1,2,3]'::jsonb, '$[*]')) b,
     ROWS FROM (dom_lenient('a'), jsonb_path_query('[]'::jsonb, '$[*]')) c

-- @null-groups none
-- @param-rejections none
-- Six former STRICT_TOTAL_BUILTINS members failed the table's own
-- admission criterion — total, not merely strict — and are out, each
-- measured returning NULL from non-null literal arguments: array_position
-- of an absent element; substring's FROM-regex form on no match (the total
-- positional form is indistinguishable at name level, so the name goes —
-- `substr` stays); scale and min_scale of NaN; to_number('',''); and
-- to_char(<datetime>, '') — the numeric/int to_char forms are total, but
-- name-level dispatch cannot tell them apart. Every row witnesses all six.
--
-- Which of the six also read @alwaysNull is about CLOSURE, not totality:
-- the evaluator computes `a`, `c` and `d` as NULL on every row. `d` names a
-- function this schema also declares, with the identical signature, so
-- pg_catalog's hides it and is the one computed. `f` reads `now()`, and
-- `e` is `to_number`, which the walk does not decide. `b` matches a regular
-- expression under the database's default collation, which the evaluator
-- does not decide either, though this pattern classifies no character.
SELECT
  array_position(ARRAY['a','b'], 'z') AS a,   -- @alwaysNull
  substring('abc' FROM 'z+')          AS b,   -- @nullable
  scale('NaN'::numeric)               AS c,   -- @alwaysNull
  min_scale('NaN'::numeric)           AS d,   -- @alwaysNull
  to_number('', '')                   AS e,   -- @nullable
  to_char(now(), '')                  AS f    -- @nullable

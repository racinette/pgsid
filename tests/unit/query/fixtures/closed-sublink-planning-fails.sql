-- @null-groups none
-- @param-rejections none
-- A closed sublink whose planning fails, behind a guard planning decides.
-- Planned alone, each sublink below fails: 1 / 0 is folded while its body
-- is planned. PostgreSQL pulls the FROM subquery up before it folds the
-- target list, so `s.g > 0` folds to TRUE and every arm after it is dropped
-- unplanned, and the statement returns its row. No returned row computes a
-- part whose planning fails, so each column takes what its other arms allow;
-- the failing guard reads as firing, so its implicit ELSE NULL is never
-- reached. Over a table's column the guard stays open, planning keeps every
-- arm, and the statement fails with division by zero.
SELECT
  CASE WHEN s.g > 0 THEN 'a'
       ELSE (SELECT 'b' || 1 / 0 WHERE false) END AS kept_arm,      -- @notNull
  CASE WHEN s.g > 0 THEN NULL
       ELSE (SELECT 1 / 0 WHERE false) END AS null_arm,             -- @alwaysNull
  CASE WHEN s.g > 0 THEN 'a'
       WHEN EXISTS (VALUES (1), (1 / 0)) THEN 'b' END AS failing_guard -- @notNull
FROM (SELECT 1 AS g) s

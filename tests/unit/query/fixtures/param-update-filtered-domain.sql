-- @null-groups none
-- @param-rejections none
-- PostgreSQL analyses an UPDATE's WHERE before its SET, so the comparison
-- types $1 as text and the nn_text column coerces it per row written, not
-- at Bind. A NULL $1 makes the filter NULL for every row, so nothing is
-- coerced and nothing raises.
-- @args ["zz", 1]
-- @param 1 nullable
-- @param 2 nullable
UPDATE ck
SET tag = $1
WHERE ck.id = $2 AND ck.name < $1
RETURNING
  id   -- @notNull

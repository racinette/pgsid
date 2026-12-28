-- @null-groups none
-- @param-rejections none
-- The operand types select one backing function, which is STRICT: with a
-- name that can be NULL the comparison can be too.
SELECT
  (c.name #=# 'Alice') AS same    -- @nullable
FROM customers c

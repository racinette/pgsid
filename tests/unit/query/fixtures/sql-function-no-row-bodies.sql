-- @null-groups none
-- @param-rejections none
-- Queries that give no value: a function's set-returning target without a
-- row, the nullable column of an inserted row, one overload of two whose body
-- has no row, and a scalar subquery of a set-returning target.
SELECT
  first_of_series(0) AS empty_series,                    -- @nullable
  insert_none(NULL) AS inserted,                         -- @nullable
  maybe_tag(c.id) AS tag,                                -- @nullable
  (SELECT generate_series(1, c.id - 1)) AS from_series   -- @nullable
FROM customers c

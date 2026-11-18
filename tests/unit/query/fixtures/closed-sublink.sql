-- @null-groups none
-- @param-rejections none
-- Closed sublinks are NOT evaluated: a sublink whose body references no
-- tables, columns or parameters is still a query, and the expression
-- evaluator computes expressions, not query bodies — rows, set operations,
-- VALUES lists, LIMIT and OFFSET, DISTINCT, a WHERE without FROM. Every
-- guard below whose sublink PostgreSQL answers TRUE therefore stays
-- nullable without a NULL to witness it, and each is recorded so. The
-- `_kept` columns are nullable on their own data: their NULL arm fires on
-- every row, whether the body is correlated, over-cap, sliced, or simply
-- TRUE.
-- @unwitnessable 0: (SELECT 7) = 7 is TRUE, so the NULL arm never fires.
-- @unwitnessable 1: the UNION body is the one row 1, so the NULL arm never
--   fires.
-- @unwitnessable 2: 5 is in the UNION body, so the NULL arm never fires.
-- @unwitnessable 4: the LIMITed series answers 1, so the NULL arm never
--   fires.
-- @unwitnessable 6: 2 is in the VALUES body, so the NULL arm never fires.
-- @unwitnessable 8: the WHERE keeps the one row 7, so the NULL arm never
--   fires.
-- @unwitnessable 9: 1 is in the ordered series, so the NULL arm never fires.
-- @unwitnessable 12: 5 is in the series, so the NULL arm never fires.
-- @unwitnessable 13: the series has a first row, so EXISTS is TRUE and the
--   NULL arm never fires.
SELECT
  CASE WHEN (SELECT 7) = 7 THEN t.id ELSE NULL END AS closed_expr,     -- @nullable
  CASE WHEN (SELECT 1 UNION SELECT 1) = 1
       THEN t.id ELSE NULL END AS setop_expr,                          -- @nullable
  CASE WHEN 5 IN (SELECT 5 UNION SELECT 6)
       THEN t.id ELSE NULL END AS setop_membership,                    -- @nullable
  CASE WHEN t.id IN (SELECT t.id UNION SELECT 9)
       THEN NULL ELSE 5 END AS setop_correlated_kept,                  -- @nullable
  CASE WHEN (SELECT generate_series(1,5) LIMIT 1) = 1
       THEN t.id ELSE NULL END AS limit_bounded_srf,                   -- @nullable
  CASE WHEN 4 IN (SELECT generate_series(1,8) LIMIT 1 OFFSET 3)
       THEN NULL ELSE 5 END AS srf_offset_kept,                        -- @nullable
  CASE WHEN 2 IN (VALUES (1),(2))
       THEN t.id ELSE NULL END AS values_membership,                   -- @nullable
  CASE WHEN t.id IN (VALUES (t.id))
       THEN NULL ELSE 5 END AS values_correlated_kept,                 -- @nullable
  CASE WHEN (SELECT 7 WHERE true) = 7
       THEN t.id ELSE NULL END AS where_filtered,                      -- @nullable
  CASE WHEN 1 IN (SELECT generate_series(1,3) ORDER BY 1)
       THEN t.id ELSE NULL END AS ordered_membership,                  -- @nullable
  CASE WHEN (SELECT DISTINCT generate_series(1,3) LIMIT 1) = 1
       THEN NULL ELSE 5 END AS distinct_sliced_kept,                   -- @nullable
  CASE WHEN (VALUES (2),(1) ORDER BY 1 USING > LIMIT 1) = 2
       THEN NULL ELSE 5 END AS values_sorted_slice_kept,               -- @nullable
  CASE WHEN 5 IN (SELECT generate_series(1, 8))
       THEN t.id ELSE NULL END AS srf_probed,                          -- @nullable
  CASE WHEN EXISTS (SELECT generate_series(1, 10000000000))
       THEN t.id ELSE NULL END AS exists_lazy,                         -- @nullable
  CASE WHEN 5 IN (SELECT generate_series(1, 2000))
       THEN NULL ELSE 5 END AS overcap_kept,                           -- @nullable
  CASE WHEN (SELECT t.id) = t.id THEN NULL ELSE 5 END AS correlated_kept -- @nullable
FROM order_events_early t

-- @null-groups none
-- @param-rejections none
-- `IS NULL` of a composite value is true of NULL and of a value whose fields
-- all are NULL: the fields are NULL, the value need not be.
SELECT
  (s.p).sku AS sku,  -- @alwaysNull
  s.p AS pair        -- @nullable
FROM (VALUES (ROW(NULL, NULL)::sku_pair), (NULL::sku_pair)) AS s(p)
WHERE s.p IS NULL

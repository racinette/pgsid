-- @null-groups none
-- @param-rejections none
-- `IS NOT NULL` of a composite value is true where every field is set, so it
-- proves the value and each of its fields. A test of one field proves that
-- field and, as a NULL value has none, the value.
SELECT
  (cc.p).sku AS sku,  -- @notNull
  (cc.p).qty AS qty,  -- @notNull
  cc.p AS pair        -- @notNull
FROM cc
WHERE cc.p IS NOT NULL

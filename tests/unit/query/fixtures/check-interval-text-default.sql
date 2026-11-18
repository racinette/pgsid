-- @null-groups none
-- @param-rejections none
-- Exclusivity over the database's DEFAULT collation, refused: ivstx's
-- column carries pg_catalog."default", and proving (-inf,'k'] misses
-- ('m',inf) needs 'k' < 'm' under it. The default collation is the
-- database's own, which the analysis does not know, so neither column is
-- claimed. The overlap twin is nullable on its own data: (-inf,'peak']
-- reaches into ('m','peak'], where the generator's s = 'n' row fires the
-- arm.
-- @unwitnessable 0: the CHECK says s > 'm' and the arm tests s <= 'k',
--   which no row can satisfy under any collation that orders 'k' before
--   'm'; the nullable word is the engine's refusal of an order it cannot
--   know.
SELECT
  CASE WHEN t.s <= 'k' THEN NULL ELSE 5 END AS text_order,     -- @nullable
  CASE WHEN t.s <= 'peak' THEN NULL ELSE 5 END AS text_overlap -- @nullable
FROM ivstx t

-- @null-groups none
-- @param-rejections none
-- Containment over the database's DEFAULT collation, refused: cais's
-- column carries pg_catalog."default", and selecting the arm needs 'p'
-- vs 'm' to ORDER under it. The default collation is the database's own,
-- which the analysis does not know, so the order is unknown and the claim
-- stays unmade — though every returned row (the generator's 'peak') was
-- enforced through the o IS NOT NULL arm.
-- @unwitnessable 0: every conforming cais row with s >= 'p' satisfied
--   the arm, so no NULL can exist here; the nullable word is the
--   engine's refusal of an order it cannot know.
SELECT
  o -- @nullable
FROM cais
WHERE s >= 'p'

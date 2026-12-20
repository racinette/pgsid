-- @null-groups none
-- @param-rejections none
-- The arm's filter compares the target row with $2, so a NULL $2 makes it
-- NULL and the conflicting row is left alone: val's NOT NULL constraint
-- never sees the NULL. Against param-onconflict-filtered-domain, the plain
-- constraint is checked per row written, not at Bind.
-- @args [1, "zz"]
-- @args [791, "zz"]
-- @param 1 notNull
-- @param 2 nullable
INSERT INTO ck (id)
VALUES ($1)
ON CONFLICT (id) DO UPDATE SET val = $2 WHERE ck.name < $2
RETURNING
  id   -- @notNull

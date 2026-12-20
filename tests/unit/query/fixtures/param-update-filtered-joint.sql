-- @null-groups none
-- @param-rejections none
-- COALESCE($1, $2) rejects only the pair, and the pair includes $1, whose
-- NULL already makes the row filter NULL for every row: binding both NULL
-- updates nothing, so no set is claimed.
-- @args ["zz-joint-a@x.y", "zz-joint-b@x.y"]
-- @param 1 nullable
-- @param 2 nullable
UPDATE u
SET email = coalesce($1, $2)
WHERE u.email < $1
RETURNING
  id   -- @notNull

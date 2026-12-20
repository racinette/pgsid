-- @null-groups none
-- @param-rejections none
-- The row filter compares the target column with the parameter the SET
-- writes, so a NULL $1 makes the filter NULL for every row: no row is
-- updated, and the NOT NULL column never sees the NULL.
-- @args ["zz-filtered@x.y", 1]
-- @param 1 nullable
-- @param 2 nullable
UPDATE u
SET email = $1
WHERE u.id = $2 AND u.email < $1
RETURNING
  id   -- @notNull

-- @null-groups none
-- @param-rejections none
-- The row filter mentions $1, but its disjunct `$1 IS NULL` passes a NULL
-- binding through, so the NULL reaches the NOT NULL column. A filter
-- excludes a parameter's rejection only where its NULL cannot be true.
-- (The comparison comes first: PostgreSQL deduces $1's type from its first
-- use, and a bare `$1 IS NULL` fails PREPARE.)
-- @args ["unfiltered@x.y", 0]
-- @param 1 notNull
-- @param 2 nullable
UPDATE u
SET email = $1
WHERE u.id >= $2 AND (u.email < $1 OR $1 IS NULL)
RETURNING
  id   -- @notNull

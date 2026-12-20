-- @null-groups none
-- @param-rejections none
-- ON CONFLICT DO UPDATE is analysed SET first: the assignment types $2 as
-- nn_text, and Bind rejects a NULL whatever the arm's filter would do with
-- it, on the insert path too.
-- @args [1, "zz"]
-- @args [790, "zz"]
-- @param 1 notNull
-- @param 2 notNull
INSERT INTO ck (id)
VALUES ($1)
ON CONFLICT (id) DO UPDATE SET tag = $2 WHERE ck.name < $2
RETURNING
  id   -- @notNull

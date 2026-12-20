-- @null-groups none
-- @param-rejections none
-- A MERGE arm's condition is analysed before its action, so the comparison
-- types $1 as text and the nn_text column coerces it per row written. A NULL
-- $1 makes the condition NULL, the arm never runs, and nothing raises.
-- @args ["zz", 1]
-- @param 1 nullable
-- @param 2 nullable
MERGE INTO ck USING (SELECT $2::integer AS id) s ON ck.id = s.id
WHEN MATCHED AND ck.name < $1 THEN UPDATE SET tag = $1
RETURNING ck.id AS r_id  -- @notNull

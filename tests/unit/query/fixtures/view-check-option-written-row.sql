-- @null-groups none
-- @param-rejections none
-- The WHERE of a view holds of the rows read through it, and of a row written
-- through it only because the view asks: nothing in the SET says that the value
-- is there, and PostgreSQL refuses one that is not.
UPDATE tracked_shipments SET tracking_no = NULLIF(carrier, 'none')
RETURNING
  id,              -- @notNull
  tracking_no,     -- @notNull  by the check option
  old.tracking_no  -- @notNull  by the WHERE

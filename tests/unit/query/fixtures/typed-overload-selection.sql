-- @null-groups none
-- @param-rejections none
-- Typed selection among ORDINARY user overloads (charter item 5, built):
-- `pick` has two candidates, so resolveFunctionMetadata refuses. The
-- argument's type eliminates the other candidate and the survivor's metadata
-- comes back, which says nothing of a value: the integer row returns NULL of a
-- NOT NULL domain, the text row NULL of text.
-- Both rows are plpgsql, deliberately: the name-keyed body map is never
-- consulted, which is what keeps typed selection clear of the class-A
-- collision trap (a SQL-bodied overload among siblings refuses instead).
SELECT
  pick(c.id)   AS by_int,   -- @nullable
  pick(c.name) AS by_text   -- @nullable
FROM customers c

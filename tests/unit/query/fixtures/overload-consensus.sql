-- @null-groups none
-- @param-rejections none
-- Overload consensus: clean2 has two candidates, both STRICT, so the
-- guarantee closure sees through the call — the WHERE promotes c.name.
-- Consensus strictness licenses only the NULLABLE direction; what makes cl
-- notNull is the text row, which c.name's type selects and whose body
-- returns its argument. tag_of's integer row returns a NOT NULL domain,
-- which lets a NULL of its own type through. The #=# operator's operand
-- types select same_tt, whose body compares two arguments the WHERE proves
-- non-null.
SELECT
  tag_of(c.id) AS tg,             -- @nullable
  clean2(c.name) AS cl,           -- @notNull
  (c.name #=# 'Alice') AS same,   -- @notNull
  c.name AS nm                    -- @notNull
FROM customers c
WHERE clean2(c.name) = 'Alice'

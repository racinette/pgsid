-- @null-groups none
-- @param-rejections none
-- over_fn is deliberately overloaded. Which overload runs is PostgreSQL's
-- resolution choice, so metadata resolution refuses to pick one, and the
-- parameter stays nullable. The result is notNull whichever runs: the body of
-- each candidate returns a literal.
-- @args ["x"]
-- @param 1 nullable
SELECT over_fn($1) AS c1  -- @notNull

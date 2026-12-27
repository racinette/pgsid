-- @null-groups none
-- @param-rejections none
-- LANGUAGE plpgsql function returning a NOT NULL domain.
-- The domain checks a value of another type as it is converted, and none that
-- is of the domain already: the function returns NULL. Compare with
-- always_text (LANGUAGE sql, same domain return), whose body is read.
SELECT
  plpgsql_domain_fn(p.name)       AS plpgsql_nn,    -- @nullable
  plpgsql_domain_fn(p.deleted_at::text) AS plpgsql_nullarg, -- @nullable
  always_text(p.name)             AS sql_nn,        -- @notNull
  lower_strict(p.name)            AS strict_nn,     -- @notNull
  lower_strict(p.deleted_at::text)      AS strict_null   -- @nullable
FROM products p

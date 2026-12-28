CREATE DOMAIN user_id AS integer;
CREATE TABLE arrays (
  id integer PRIMARY KEY,
  ordinary integer[] NOT NULL,
  matrix integer[] NOT NULL, -- @check array_ndims(matrix) = 2
  cube integer[], -- @check array_ndims(cube) = 3
  flexible integer[] NOT NULL, -- @check array_ndims(flexible) IN (1, 2)
  optional_flexible integer[], -- @check array_ndims(optional_flexible) IN (1, 2)
  owners user_id[] NOT NULL -- @check array_ndims(owners) = 2
);
CREATE VIEW array_view AS SELECT matrix, flexible FROM arrays;

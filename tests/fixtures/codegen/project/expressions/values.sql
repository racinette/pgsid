-- name: NextEventId
SELECT @id::bigint + 1;

-- name: EventLabel
SELECT upper(@state::text) || ': ' || @note::text;

-- name: IsLate
SELECT @created::timestamptz > @deadline::timestamptz;

-- name: RoundedScore
SELECT round(@score::numeric, 2);

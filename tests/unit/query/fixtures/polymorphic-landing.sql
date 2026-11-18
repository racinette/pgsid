-- @null-groups none
-- @param-rejections none
-- A POLYMORPHIC SIGNATURE, on both sides of the check that reads it.
--
-- `survivorConsensus` decides two things per candidate row: an UNKNOWN operand
-- must land on a parameter with immutable I/O, because the landing runs that
-- type's input function; and the RESULT must be base-kind, because a
-- pseudo-typed result names no concrete type to thread upward. Both read the
-- SIGNATURE's declared spelling, which for a polymorphic row is
-- `anycompatible` or `anycompatiblearray` — never a base type, never in a set
-- of them. So the check that was meant to catch a stable input function caught
-- every polymorphic call instead.
--
-- The tell was that the same call folded or did not by whether an argument had
-- been SPELLED with its type: `array_position(ARRAY['a','b'], 'z'::text)` was
-- closed while `array_position(ARRAY['a','b'], 'z')` was open, which is not a
-- fact about volatility.
--
-- `found` and `missing` are the unknown-landing half, in both directions.
-- `remaining` and `emptied` are the polymorphic-RESULT half: `array_remove`
-- returns `anycompatiblearray`, so nothing ABOVE it could close either, and
-- the refusal propagated up the whole expression.
--
-- `gated` lands an unknown literal on `date`, whose input reads DateStyle for
-- an ambiguous spelling: `array_position(ARRAY['2020-01-02'::date],
-- '01/02/2020')` is 1 under MDY and NULL under DMY. A year-first spelling
-- reads the same under every DateStyle, so this one is decided, and it finds
-- nothing.
SELECT
  array_position(ARRAY['a','b'], 'a')                     AS found,      -- @notNull
  array_position(ARRAY['a','b'], 'z')                     AS missing,    -- @alwaysNull
  array_length(array_remove(ARRAY['a','b'], 'a'), 1)      AS remaining,  -- @notNull
  array_length(array_remove(ARRAY['a'], 'a'), 1)          AS emptied,    -- @alwaysNull
  array_position(ARRAY['2020-01-02'::date], '2020-01-03') AS gated       -- @alwaysNull
FROM mesh

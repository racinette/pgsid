-- @null-groups none
-- @param-rejections none
-- List membership exclusion, the CHECK IN side. guest_status_note's AND carries
-- `status IN ('in-flight','arrived','housed','checked-out')` — rendered
-- `= ANY (ARRAY[...])`, a notFALSE OR-fact on the constraint's spine. A
-- guard naming a point OUTSIDE the list is excluded by every member
-- (point-vs-point distinctness through the anchor questions), so it can
-- never fire. A ray BELOW every member would be excluded the same way if
-- the order were known, but the column carries the database's default
-- collation, whose order the analysis does not know, so the ray keeps its
-- nullability. A guard naming a MEMBER is untouched: the 'arrived' rows
-- fire it and witness the NULL.
-- Guard-side IN (landed 2026-08-16): the same questions spelled as an IN
-- list reach the same answers — the guard desugars into the arms the OR
-- rule already walks. NOT IN is a conjunction and keeps its nullability:
-- every guest row's status is one of the four members, so `NOT IN
-- ('cancelled','void')` is TRUE on every row and witnesses the NULL.
-- @unwitnessable 1: every member orders after 'a' under any collation the
--   data was generated in, so no row fires the ray; the nullable word is
--   the engine's refusal of an order it cannot know.
SELECT
  CASE WHEN g.status = 'cancelled' THEN NULL ELSE 5 END AS outside_point, -- @notNull
  CASE WHEN g.status < 'a' THEN NULL ELSE 5 END AS outside_ray,           -- @nullable
  CASE WHEN g.status = 'arrived' THEN NULL ELSE 5 END AS member_kept,     -- @nullable
  CASE WHEN g.status IN ('cancelled', 'void')
       THEN NULL ELSE 5 END AS outside_in_list,                           -- @notNull
  CASE WHEN g.status IN ('arrived', 'cancelled')
       THEN NULL ELSE 5 END AS member_in_list_kept,                       -- @nullable
  CASE WHEN g.status NOT IN ('cancelled', 'void')
       THEN NULL ELSE 5 END AS not_in_kept                                -- @nullable
FROM guest g

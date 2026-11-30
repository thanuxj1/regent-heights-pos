-- A meal plan for each room of a booking.
--
-- An agent's group in two rooms may take Bed & Breakfast in one and Half Board
-- in the other. The plan used to be one for the whole booking; it now lives on
-- each room line, with what that room's guests are charged for it.
--
--   BOOKING_ROOM.meal_plan_id   the room's plan; NULL = room only
--   BOOKING_ROOM.meal_charges   that plan for the room's own adults and children,
--                               for the whole stay
--
-- BOOKING.meal_plan_id stays as the booking's main plan (what lists and reports
-- show), and BOOKING.meal_charges stays the total of the rooms' charges.
--
-- Existing bookings: every room takes the booking's plan. The booking's whole
-- meal charge is put on its first room, so the totals (and the folio line at
-- check-in, which adds the rooms of a plan together) are exactly as quoted.

ALTER TABLE "BOOKING_ROOM"
  ADD COLUMN IF NOT EXISTS meal_plan_id INTEGER REFERENCES "MEAL_PLAN"(plan_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS meal_charges NUMERIC(12,2) NOT NULL DEFAULT 0;

UPDATE "BOOKING_ROOM" br
   SET meal_plan_id = b.meal_plan_id
  FROM "BOOKING" b
 WHERE b.booking_id = br.booking_id
   AND b.meal_plan_id IS NOT NULL
   AND br.meal_plan_id IS NULL;

UPDATE "BOOKING_ROOM" br
   SET meal_charges = b.meal_charges
  FROM "BOOKING" b
 WHERE b.booking_id = br.booking_id
   AND COALESCE(b.meal_charges, 0) > 0
   AND br.booking_room_id = (SELECT MIN(x.booking_room_id) FROM "BOOKING_ROOM" x WHERE x.booking_id = b.booking_id);

CREATE INDEX IF NOT EXISTS idx_booking_room_meal_plan ON "BOOKING_ROOM"(meal_plan_id);

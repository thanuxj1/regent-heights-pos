// t42-extend-stay.mjs — Regent, 2026-12-15: a guest due out today said they would
// stay a few more days, and the desk had no way to move the check-out date
// (Edit Booking refuses dates once a guest is checked in, because the nights are
// already on the bill). Extend Stay moves the date and bills the extra nights.
//  • the date moves, and the extra nights (room + room tax) go on the bill;
//  • the room is then held for those nights: nobody else can book it;
//  • a room someone else has booked in those nights stops the extension, with who;
//  • an earlier date, or a booking not checked in, is refused and changes nothing;
//  • a percentage discount follows the extra nights; no late fee once extended.
import { ctx, api, pool, t, eq, ok, status, section, finish } from "./lib.mjs";
import { hotelDay } from "../utils/hotelTime.js";

const { A } = await ctx();
const owner = A.owner.token;
const cashier = A.cashier.token;
const sfx = Date.now().toString(36).slice(-5);

const today = hotelDay(0);
const yesterday = hotelDay(-1);
const plus = (n) => hotelDay(n);
let roomTypeId, room1, room2, room3;

section("setup");
await t("a room type with three rooms", async () => {
  const rt = await api(owner, "POST", "/hotel/room-types", {
    b_id: A.b_id, type_name: `ZZQA Extend ${sfx}`, base_rate: 5000, max_adults: 2, max_children: 0,
  });
  status(rt, 201);
  roomTypeId = rt.data.room_type_id;
  const mk = async (n) => {
    const r = await api(owner, "POST", "/hotel/rooms", { b_id: A.b_id, room_type_id: roomTypeId, room_number: `EX${n}-${sfx}` });
    status(r, 201);
    return r.data.room_id;
  };
  room1 = await mk(1); room2 = await mk(2); room3 = await mk(3);
});

const book = async (name, inDate, outDate, room, extra = {}) => {
  const res = await api(cashier, "POST", "/hotel/bookings", {
    b_id: A.b_id, check_in_date: today, check_out_date: plus(1), tax_pct: 10,
    guest: { full_name: `ZZQA ${name} ${sfx}`, phone: `0748${Math.floor(Math.random() * 1e6)}` },
    rooms: [{ room_type_id: roomTypeId, rate_per_night: 5000 }], adults: 1, children: 0, ...extra,
  });
  status(res, 201);
  const id = res.data.booking_id;
  // Bookings can't be taken for past dates, so take one for tonight and move it.
  if (inDate !== today || outDate !== plus(1)) {
    await pool.query(`UPDATE "BOOKING" SET check_in_date=$2, check_out_date=$3,
                        nights = GREATEST(1, $3::date - $2::date) WHERE booking_id=$1`, [id, inDate, outDate]);
  }
  if (room) {
    const b = (await api(cashier, "GET", `/hotel/bookings/${id}`)).data;
    await pool.query(`UPDATE "BOOKING_ROOM" SET room_id=$2 WHERE booking_room_id=$1`, [b.rooms[0].booking_room_id, room]);
  }
  return id;
};
const checkInto = async (id, room) => {
  const b = (await api(cashier, "GET", `/hotel/bookings/${id}`)).data;
  return api(cashier, "POST", `/hotel/bookings/${id}/check-in`, {
    room_assignments: [{ booking_room_id: b.rooms[0].booking_room_id, room_id: room }],
    ...(b.check_in_date && String(b.check_in_date).slice(0, 10) < today ? { late_check_in: true } : {}),
  });
};
const folioOf = async (id) => (await api(cashier, "GET", `/hotel/bookings/${id}/folio`)).data;
const sum = (items, src) => items.filter((i) => i.source === src).reduce((s, i) => s + Number(i.amount), 0);

section("the guest due out today stays two more nights");
let stay;
await t("checked in yesterday, due out today", async () => {
  stay = await book("Stayer", yesterday, today);
  const res = await checkInto(stay, room1);
  status(res, 200);
  const f = await folioOf(stay);
  eq(sum(f.items, "room"), 5000, "one night billed at check-in");
  eq(sum(f.items, "tax"), 500, "its tax");
});

await t("extending to the day after tomorrow works for the front desk", async () => {
  const res = await api(cashier, "POST", `/hotel/bookings/${stay}/extend`, { check_out_date: plus(2) });
  status(res, 200);
  eq(res.data.extra_nights, 2, "extra nights");
  eq(Number(res.data.added), 11000, "added to the bill (2 × 5000 + 10% tax)");
});

await t("the booking now ends on the new date, three nights", async () => {
  const b = (await api(cashier, "GET", `/hotel/bookings/${stay}`)).data;
  eq(String(b.check_out_date).slice(0, 10) === plus(2) || new Date(b.check_out_date).toDateString() === new Date(`${plus(2)}T00:00:00`).toDateString(), true, `check_out_date ${b.check_out_date}`);
  eq(Number(b.nights), 3, "nights");
  eq(b.status, "checked_in", "still in house");
  eq(Number(b.room_charges), 15000, "room charges on the booking");
});

await t("the bill carries the extra nights and their tax", async () => {
  const f = await folioOf(stay);
  eq(sum(f.items, "room"), 15000, "room");
  eq(sum(f.items, "tax"), 1500, "tax");
  eq(Number(f.total_charges), 16500, "total");
  ok(f.items.some((i) => /2 extra nights/.test(i.description)), "a line says 2 extra nights");
});

await t("no late check-out fee is pending once extended", async () => {
  const f = await folioOf(stay);
  ok(!f.late_checkout?.late, `late_checkout: ${JSON.stringify(f.late_checkout)}`);
});

await t("the room is held for those nights: a booking on it for tomorrow is refused", async () => {
  const res = await api(cashier, "POST", "/hotel/bookings", {
    b_id: A.b_id, check_in_date: plus(1), check_out_date: plus(2), tax_pct: 0,
    guest: { full_name: `ZZQA Walkin ${sfx}`, phone: `0749${Math.floor(Math.random() * 1e6)}` },
    rooms: [{ room_type_id: roomTypeId, room_id: room1, rate_per_night: 5000 }], adults: 1, children: 0,
  });
  status(res, 409);
});

await t("the activity log records the extension", async () => {
  const { rows } = await pool.query(
    `SELECT summary FROM "ACTIVITY_LOG" WHERE entity='booking' AND entity_id=$1 AND summary LIKE 'Extended stay%'`, [String(stay)]);
  eq(rows.length, 1, "one log line");
});

section("refusals change nothing");
await t("a date not after the current check-out is refused", async () => {
  const res = await api(cashier, "POST", `/hotel/bookings/${stay}/extend`, { check_out_date: plus(1) });
  status(res, 400);
  const f = await folioOf(stay);
  eq(Number(f.total_charges), 16500, "bill unchanged");
});

await t("a booking not yet checked in is sent to Edit Booking", async () => {
  const id = await book("NotIn", today, plus(1));
  const res = await api(cashier, "POST", `/hotel/bookings/${id}/extend`, { check_out_date: plus(3) });
  status(res, 409);
  ok(/Edit Booking/.test(res.data.message), res.data.message);
});

await t("no date at all is refused", async () => {
  const res = await api(cashier, "POST", `/hotel/bookings/${stay}/extend`, {});
  status(res, 400);
});

section("someone else has the room later");
let inRoom2, nextGuest;
await t("guest in room 2 until tomorrow; another guest booked into room 2 from the day after", async () => {
  inRoom2 = await book("Room2", today, plus(1));
  status(await checkInto(inRoom2, room2), 200);
  nextGuest = await book("Next", today, plus(1), room2);
  await pool.query(`UPDATE "BOOKING" SET check_in_date=$2, check_out_date=$3, nights=1 WHERE booking_id=$1`,
    [nextGuest, plus(2), plus(3)]);
});

await t("extending into that booking is refused, naming it", async () => {
  const res = await api(cashier, "POST", `/hotel/bookings/${inRoom2}/extend`, { check_out_date: plus(4) });
  status(res, 409);
  ok(/ZZQA Next/.test(res.data.message), res.data.message);
  const f = await folioOf(inRoom2);
  eq(sum(f.items, "room"), 5000, "nothing billed");
  const b = (await api(cashier, "GET", `/hotel/bookings/${inRoom2}`)).data;
  eq(Number(b.nights), 1, "nights unchanged");
});

await t("extending up to the day that booking arrives is fine", async () => {
  const res = await api(cashier, "POST", `/hotel/bookings/${inRoom2}/extend`, { check_out_date: plus(2) });
  status(res, 200);
  eq(res.data.extra_nights, 1, "extra nights");
});

section("a percentage discount follows the extra nights");
await t("10% off: the extra night carries 10% off too", async () => {
  const id = await book("Disc", today, plus(1), null, { discount_pct: 10 });
  status(await checkInto(id, room3), 200);
  const before = await folioOf(id);
  const res = await api(cashier, "POST", `/hotel/bookings/${id}/extend`, { check_out_date: plus(2) });
  status(res, 200);
  const f = await folioOf(id);
  // one night: 5000 + 500 tax = 5500, less 10% = 4950
  eq(+(Number(f.total_charges) - Number(before.total_charges)).toFixed(2), 4950, "added");
  eq(Number(res.data.added), 4950, "reported");
});

section("a meal plan follows the extra nights");
await t("half board for 2 adults: the extra night carries the plan too", async () => {
  const mp = await api(owner, "POST", "/hotel/meal-plans", {
    b_id: A.b_id, plan_code: `X${sfx}`.slice(0, 10), plan_name: `ZZQA HB ${sfx}`, supplement_per_adult: 1500, supplement_per_child: 0,
  });
  status(mp, 201);
  const id = await book("Meal", today, plus(1), null, { meal_plan_id: mp.data.plan_id, adults: 2, tax_pct: 0 });
  const r4 = await api(owner, "POST", "/hotel/rooms", { b_id: A.b_id, room_type_id: roomTypeId, room_number: `EX4-${sfx}` });
  status(r4, 201);
  status(await checkInto(id, r4.data.room_id), 200);
  eq(sum((await folioOf(id)).items, "meal"), 3000, "one night of plan at check-in");
  const res = await api(cashier, "POST", `/hotel/bookings/${id}/extend`, { check_out_date: plus(3) });
  status(res, 200);
  const f = await folioOf(id);
  eq(sum(f.items, "meal"), 9000, "three nights of plan");
  eq(sum(f.items, "room"), 15000, "three nights of room");
});

await finish("t42-extend-stay.mjs");

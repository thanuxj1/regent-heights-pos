// t45-past-booking.mjs — client request of 2026-12-31: the system / PC was down,
// so stays could not be entered at the time and past dates were refused.
//  • a booking can be taken for past dates (a year back at most);
//  • a stay already over checks in once confirmed, then pays and checks out;
//  • no late check-out fee for it, and today's room status is left alone;
//  • its charges are dated the day the stay began;
//  • a guest in the room today does not block it, another guest in the room on
//    those same nights does.
import { ctx, api, pool, t, eq, ok, status, section, finish } from "./lib.mjs";
import { hotelDay } from "../utils/hotelTime.js";

const { A } = await ctx();
const owner = A.owner.token;
const cashier = A.cashier.token;
const sfx = Date.now().toString(36).slice(-5);
const day = hotelDay;
let roomTypeId, room1, room2;

const book = (inDate, outDate, name) => api(cashier, "POST", "/hotel/bookings", {
  b_id: A.b_id, check_in_date: inDate, check_out_date: outDate, tax_pct: 0,
  guest: { full_name: `ZZQA ${name} ${sfx}`, phone: `0748${Math.floor(Math.random() * 1e6)}` },
  rooms: [{ room_type_id: roomTypeId, rate_per_night: 5000 }], adults: 1, children: 0,
});
const checkInto = async (id, room, extra = {}) => {
  const b = (await api(cashier, "GET", `/hotel/bookings/${id}`)).data;
  return api(cashier, "POST", `/hotel/bookings/${id}/check-in`, {
    room_assignments: [{ booking_room_id: b.rooms[0].booking_room_id, room_id: room }], ...extra,
  });
};
const hk = async (room) => (await pool.query(`SELECT hk_status FROM "ROOM" WHERE room_id=$1`, [room])).rows[0].hk_status;

section("setup");
await t("two rooms, one with a guest in it today", async () => {
  const rt = await api(owner, "POST", "/hotel/room-types", {
    b_id: A.b_id, type_name: `ZZQA Past ${sfx}`, base_rate: 5000, max_adults: 2, max_children: 0,
  });
  status(rt, 201);
  roomTypeId = rt.data.room_type_id;
  const r1 = await api(owner, "POST", "/hotel/rooms", { b_id: A.b_id, room_type_id: roomTypeId, room_number: `PB1-${sfx}` });
  const r2 = await api(owner, "POST", "/hotel/rooms", { b_id: A.b_id, room_type_id: roomTypeId, room_number: `PB2-${sfx}` });
  room1 = r1.data.room_id; room2 = r2.data.room_id;
  const now = await book(day(0), day(1), "Now");
  status(now, 201);
  status(await checkInto(now.data.booking_id, room1), 200);
  await pool.query(`UPDATE "ROOM" SET hk_status='clean' WHERE room_id = ANY($1::int[])`, [[room1, room2]]);
});

section("a stay that is already over");
let past;
await t("can be booked", async () => {
  const res = await book(day(-5), day(-3), "Missed");
  status(res, 201);
  past = res.data.booking_id;
  eq(Number(res.data.grand_total), 10000, "two nights");
});
await t("the room it was in counts as free for those dates", async () => {
  const res = await api(cashier, "GET", `/hotel/availability?b_id=${A.b_id}&check_in=${day(-5)}&check_out=${day(-3)}&exclude_booking=${past}`);
  status(res, 200);
  const type = res.data.room_types.find((x) => x.room_type_id === roomTypeId);
  ok(type.available_rooms.some((r) => r.room_id === room1), "room 1 offered");
});
await t("asks to be confirmed before check-in", async () => {
  const res = await checkInto(past, room1);
  status(res, 409);
  eq(res.data.late_check_in, true, "late_check_in flag");
});
await t("confirmed, checks in although another guest is in that room today", async () => {
  status(await checkInto(past, room1, { late_check_in: true }), 200);
});
await t("no late fee is quoted, and the charges carry the stay's own date", async () => {
  const f = await api(cashier, "GET", `/hotel/bookings/${past}/folio`);
  status(f, 200);
  ok(!f.data.late_checkout, "nothing late");
  eq(f.data.total_charges, 10000, "bill");
  const { rows } = await pool.query(
    `SELECT DISTINCT item_date::text AS d FROM "FOLIO_ITEM" WHERE folio_id=$1`, [f.data.folio_id]);
  eq(rows.map((r) => r.d).join(), day(-5), "item date");
});
await t("pays and checks out for the plain bill", async () => {
  const res = await api(cashier, "POST", `/hotel/bookings/${past}/check-out`, { settle_amount: 10000, method: "cash" });
  status(res, 200);
  eq(res.data.total_charges, 10000, "no late fee");
  eq(res.data.late_checkout, null, "late_checkout");
});
await t("the room's status today was not touched", async () => {
  eq(await hk(room1), "clean", "room 1");
});

section("guards");
await t("the same nights in the same room are refused, the other room is fine", async () => {
  const twice = await book(day(-4), day(-3), "Twice");
  status(twice, 201);
  const res = await checkInto(twice.data.booking_id, room1, { late_check_in: true });
  status(res, 409);
  ok(/another guest on those nights/.test(res.data.message), res.data.message);
  status(await checkInto(twice.data.booking_id, room2, { late_check_in: true }), 200);
});
await t("the night after it left is free", async () => {
  const next = await book(day(-3), day(-2), "Next");
  status(next, 201);
  status(await checkInto(next.data.booking_id, room1, { late_check_in: true }), 200);
});
await t("a missed arrival still staying checks in without confirming", async () => {
  const still = await book(day(-2), day(1), "Still");
  status(still, 201);
  // room 2 is held by "Twice" until it is checked out
  const id2 = (await pool.query(
    `SELECT b.booking_id FROM "BOOKING" b JOIN "GUEST" g USING (guest_id) WHERE g.full_name=$1`, [`ZZQA Twice ${sfx}`])).rows[0].booking_id;
  status(await api(cashier, "POST", `/hotel/bookings/${id2}/check-out`, { settle_amount: 5000, method: "cash" }), 200);
  status(await checkInto(still.data.booking_id, room2), 200);
});
await t("a mistyped year is refused", async () => {
  const res = await book("2016-01-01", "2016-01-02", "Typo");
  status(res, 400);
  ok(/check the year/.test(res.data.message), res.data.message);
});

await finish("t45-past-booking.mjs");

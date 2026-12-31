// t46-free-stay.mjs — client request of 2026-12-31: some guests do not pay (the
// owner's friend). Check-out can give what is owed free, with a reason.
//  • a reason is required, and the front desk needs a manager's PIN;
//  • the bill closes at zero with no payment recorded;
//  • reports count none of it, on any day or under any heading;
//  • what the guest did pay stays.
import { ctx, api, pool, t, eq, ok, status, section, finish } from "./lib.mjs";
import { hotelDay } from "../utils/hotelTime.js";

const { A } = await ctx();
const owner = A.owner.token;
const cashier = A.cashier.token;
const sfx = Date.now().toString(36).slice(-5);
const PIN = "975310";
let roomTypeId, room1;

const stay = async (inDate, outDate, name) => {
  const res = await api(cashier, "POST", "/hotel/bookings", {
    b_id: A.b_id, check_in_date: inDate, check_out_date: outDate, tax_pct: 0,
    guest: { full_name: `ZZQA ${name} ${sfx}`, phone: `0749${Math.floor(Math.random() * 1e6)}` },
    rooms: [{ room_type_id: roomTypeId, rate_per_night: 5000 }], adults: 1, children: 0,
  });
  status(res, 201);
  const id = res.data.booking_id;
  const b = (await api(cashier, "GET", `/hotel/bookings/${id}`)).data;
  status(await api(cashier, "POST", `/hotel/bookings/${id}/check-in`, {
    room_assignments: [{ booking_room_id: b.rooms[0].booking_room_id, room_id: room1 }], late_check_in: true,
  }), 200);
  return id;
};
const out = (who, id, body) => api(who, "POST", `/hotel/bookings/${id}/check-out`, body);
const sheet = async () => {
  const r = await api(owner, "GET", `/reports/sales-summary?b_id=${A.b_id}&from=${hotelDay(-9)}&to=${hotelDay(0)}`);
  status(r, 200);
  return JSON.stringify(r.data.days.map((d) => [d.day, d.room, d.meal, d.laundry, d.total]).filter((d) => d[4]));
};

section("setup");
await t("a room, and a manager's approval PIN", async () => {
  const rt = await api(owner, "POST", "/hotel/room-types", {
    b_id: A.b_id, type_name: `ZZQA Free ${sfx}`, base_rate: 5000, max_adults: 2, max_children: 0,
  });
  status(rt, 201);
  roomTypeId = rt.data.room_type_id;
  const r = await api(owner, "POST", "/hotel/rooms", { b_id: A.b_id, room_type_id: roomTypeId, room_number: `FR1-${sfx}` });
  status(r, 201);
  room1 = r.data.room_id;
  status(await api(owner, "PUT", "/security/approval-pin", { pin: PIN }), 200);
});

section("a stay nobody pays for");
let id, before;
await t("needs a reason", async () => {
  before = await sheet();
  id = await stay(hotelDay(-8), hotelDay(-6), "Friend");
  // Laundry posted today, the room dated the day the stay began: two days, two headings.
  status(await api(cashier, "POST", `/hotel/bookings/${id}/folio/items`, { source: "laundry", description: "ZZQA shirts", qty: 1, unit_price: 750 }), 201);
  status(await out(owner, id, { comp_reason: "  ", pin: PIN }), 400);
});
await t("the front desk needs the right PIN", async () => {
  status(await out(cashier, id, { comp_reason: "Owner's friend" }), 403);
  status(await out(cashier, id, { comp_reason: "Owner's friend", pin: "000000" }), 403);
  eq((await api(cashier, "GET", `/hotel/bookings/${id}`)).data.status, "checked_in", "still in house");
});
await t("with both, checks out owing nothing and paying nothing", async () => {
  const res = await out(cashier, id, { comp_reason: "Owner's friend", pin: PIN });
  status(res, 200);
  eq(res.data.given_free, 10750, "given free");
  eq(res.data.balance, 0, "balance");
  const f = (await api(cashier, "GET", `/hotel/bookings/${id}/folio`)).data;
  eq(f.status, "closed", "bill");
  eq(f.payments.length, 0, "payments");
  ok(f.items.some((i) => /Owner's friend/.test(i.description)), "reason is on the bill");
});
await t("the reports are exactly as they were, day by day and heading by heading", async () => {
  eq(await sheet(), before, "sales summary");
});
await t("the Activity Log has the amount, the reason and an approver", async () => {
  let s = "";
  for (let i = 0; i < 20 && !s; i++) {
    const { rows } = await pool.query(
      `SELECT summary FROM "ACTIVITY_LOG" WHERE entity='booking' AND entity_id=$1 AND action='check_out'`, [String(id)]);
    s = rows[0]?.summary || "";
    if (!s) await new Promise((r) => setTimeout(r, 100));
  }
  ok(/10750\.00 given FREE OF CHARGE: Owner's friend\. Approved by/.test(s), s);
});

section("part paid");
await t("what was paid stays, only the rest is free", async () => {
  const p = await stay(hotelDay(0), hotelDay(1), "Part");
  status(await api(cashier, "POST", `/hotel/bookings/${p}/payments`, { amount: 2000, method: "card", kind: "advance" }), 201);
  const res = await out(owner, p, { comp_reason: "Owner's friend", pin: PIN });
  status(res, 200);
  eq(res.data.given_free, 3000, "given free");
  eq(res.data.total_charges, 2000, "the bill is what was paid");
});
await t("a fully paid bill has nothing to give free", async () => {
  const p = await stay(hotelDay(0), hotelDay(1), "Paid");
  status(await api(cashier, "POST", `/hotel/bookings/${p}/payments`, { amount: 5000, method: "card", kind: "advance" }), 201);
  status(await out(owner, p, { comp_reason: "Owner's friend", pin: PIN }), 409);
  status(await out(cashier, p, {}), 200);
});

// Later files expect a property with no PIN.
await api(owner, "DELETE", "/security/approval-pin");
await finish("t46-free-stay.mjs");

// t43-room-service-charge.mjs — Regent, 2026-12-15: a room-service order rung up
// at the till with a service charge reached the guest's bill without it, so the
// desk posted the service charge again by hand.
//  • a new room-service order carries its service charge (and tax on it) to the bill;
//  • the till's discount on a new room-service order reaches the bill too;
//  • an order already with the kitchen, charged to a room, keeps its service charge;
//  • no service charge: the bill is as before; a nonsense charge is ignored.
import { ctx, api, pool, t, eq, ok, status, section, finish } from "./lib.mjs";
import { hotelDay } from "../utils/hotelTime.js";

const { A } = await ctx();
const owner = A.owner.token;
const cashier = A.cashier.token;
const sfx = Date.now().toString(36).slice(-5);
const today = hotelDay(0);

// Something bought in for the guest: needs no menu product. 2 × 500 = 1000.
const LINE = { item_name: "ZZQA Club Sandwich", unit_cost: 200, bought_from: "Kitchen", pro_quantity: 2, unit_price: 500 };
let roomId, bookingId;

section("setup");
await t("a guest checked in to a room", async () => {
  const rt = await api(owner, "POST", "/hotel/room-types", { b_id: A.b_id, type_name: `ZZQA RS ${sfx}`, base_rate: 5000, max_adults: 2 });
  status(rt, 201);
  const r = await api(owner, "POST", "/hotel/rooms", { b_id: A.b_id, room_type_id: rt.data.room_type_id, room_number: `RS-${sfx}` });
  status(r, 201);
  roomId = r.data.room_id;
  const bk = await api(cashier, "POST", "/hotel/bookings", {
    b_id: A.b_id, check_in_date: today, check_out_date: hotelDay(1), tax_pct: 0,
    guest: { full_name: `ZZQA RS Guest ${sfx}`, phone: `0745${Math.floor(Math.random() * 1e6)}` },
    rooms: [{ room_type_id: rt.data.room_type_id, rate_per_night: 5000 }], adults: 1, children: 0,
  });
  status(bk, 201);
  bookingId = bk.data.booking_id;
  const b = (await api(cashier, "GET", `/hotel/bookings/${bookingId}`)).data;
  status(await api(cashier, "POST", `/hotel/bookings/${bookingId}/check-in`, {
    room_assignments: [{ booking_room_id: b.rooms[0].booking_room_id, room_id: roomId }] }), 200);
});

const lineFor = async (orId) => {
  const f = (await api(cashier, "GET", `/hotel/bookings/${bookingId}/folio`)).data;
  return f.items.find((i) => Number(i.ref_order_id) === Number(orId));
};

section("room service rung up at the till");
await t("10% service charge and 10% tax: the bill gets 1000 + 100 + tax on both = 1210", async () => {
  const res = await api(cashier, "POST", "/hotel/room-service", {
    room_id: roomId, tax_pct: 10, service_fee: 100, items: [LINE],
  });
  status(res, 201);
  eq(Number(res.data.total), 1210, "total");
  const line = await lineFor(res.data.order.or_id);
  ok(line, "on the bill");
  eq(Number(line.amount), 1210, "bill line");
  ok(/service charge 100\.00/.test(line.description), line.description);
  const { rows: [o] } = await pool.query(`SELECT service_fee, or_totalcost FROM "ORDER" WHERE or_id=$1`, [res.data.order.or_id]);
  eq(Number(o.service_fee), 100, "order keeps its service charge");
  eq(Number(o.or_totalcost), 1100, "before tax, with service charge (as a till sale)");
});

await t("the till's discount reaches the bill too: 10% off, then 10% service, no tax = 990", async () => {
  const res = await api(cashier, "POST", "/hotel/room-service", {
    room_id: roomId, tax_pct: 0, discount_pct: 10, service_fee: 90, items: [LINE],
  });
  status(res, 201);
  eq(Number((await lineFor(res.data.order.or_id)).amount), 990, "bill line");
});

await t("no service charge: the bill is just the food", async () => {
  const res = await api(cashier, "POST", "/hotel/room-service", { room_id: roomId, tax_pct: 0, items: [LINE] });
  status(res, 201);
  const line = await lineFor(res.data.order.or_id);
  eq(Number(line.amount), 1000, "bill line");
  ok(!/service charge/.test(line.description), line.description);
});

await t("a negative or huge service charge is not taken as typed", async () => {
  const neg = await api(cashier, "POST", "/hotel/room-service", { room_id: roomId, tax_pct: 0, service_fee: -500, items: [LINE] });
  status(neg, 201);
  eq(Number(neg.data.total), 1000, "negative ignored");
  const big = await api(cashier, "POST", "/hotel/room-service", { room_id: roomId, tax_pct: 0, service_fee: 999999, items: [LINE] });
  status(big, 201);
  eq(Number(big.data.total), 2000, "capped at the order itself");
});

section("an order already with the kitchen, charged to the room");
const kot = async (tag, serviceFee) => {
  const res = await api(cashier, "POST", "/orders/with-items", {
    order: { or_tax: 0, or_totalcost: 1000 + serviceFee, or_totalCostWtax: 1000 + serviceFee, or_status: "pending",
      or_type: "dine-in", u_id: A.cashier.u_id, b_id: A.b_id, table_id: null, discount_pct: 0, service_fee: serviceFee,
      client_ref: `zzqa-rs-${sfx}-${tag}` },
    items: [LINE],
  });
  status(res, 201);
  return res.data.data?.or_id ?? res.data.or_id;
};

await t("the till sends its service charge: it goes on the bill", async () => {
  const id = await kot("a", 100);
  const res = await api(cashier, "POST", "/hotel/room-service/charge-order", { order_id: id, room_id: roomId, tax_pct: 0, service_fee: 100 });
  status(res, 200);
  eq(Number(res.data.total), 1100, "total");
  eq(Number((await lineFor(id)).amount), 1100, "bill line");
});

await t("an older till that sends none: the order's own service charge is kept", async () => {
  const id = await kot("b", 100);
  const res = await api(cashier, "POST", "/hotel/room-service/charge-order", { order_id: id, room_id: roomId, tax_pct: 0 });
  status(res, 200);
  eq(Number((await lineFor(id)).amount), 1100, "bill line");
});

await t("check-out bills what the guest was charged, once", async () => {
  const f = (await api(cashier, "GET", `/hotel/bookings/${bookingId}/folio`)).data;
  const rs = f.items.filter((i) => i.source === "restaurant").reduce((s, i) => s + Number(i.amount), 0);
  // 1210 + 990 + 1000 + 1000 + 2000 + 1100 + 1100
  eq(+rs.toFixed(2), 8400, "room service on the bill");
  const ids = f.items.filter((i) => i.ref_order_id).map((i) => i.ref_order_id);
  eq(new Set(ids).size, ids.length, "no order twice");
});

await finish("t43-room-service-charge.mjs");

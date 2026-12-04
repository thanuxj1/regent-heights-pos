// t41-complimentary.mjs — giving food away free of charge. A complimentary sale is
// a real order with its items at their normal prices, so stock goes out and the
// value given away is known, but nothing is collected: it is not revenue, not in
// a drawer, not owed, and cannot be refunded. It needs a reason, a manager's PIN
// once one is set (like a discount), and shows in Reports on its own line.
import { ctx, api, pool, t, eq, ok, status, section, finish } from "./lib.mjs";
import { hotelDay } from "../utils/hotelTime.js";
import { sessionTotals } from "../utils/cashDrawer.js";

const { A, stamp } = await ctx();
const owner = A.owner.token;
const cashier = A.cashier.token;
const today = hotelDay(0);
const tag = stamp.toLowerCase();
const PIN = "975310";

let bproId, sessionId;
let n = 0;
const sale = (extra = {}, qty = 1) => {
  n += 1;
  return api(cashier, "POST", "/orders/with-items", {
    order: {
      or_tax: 0, or_totalcost: 300 * qty, or_totalCostWtax: 300 * qty, or_status: "completed", or_type: "takeaway",
      u_id: A.cashier.u_id, b_id: A.b_id, client_ref: `${tag}-t41-${n}`, ...extra,
    },
    items: [{ Bpro_id: bproId, pro_quantity: qty, unit_price: 300 }],
  });
};
const summary = async () => {
  const r = await api(owner, "GET", `/reports/summary?b_id=${A.b_id}&from=${today}&to=${today}`);
  status(r, 200);
  return r.data;
};
const sheetToday = async () => {
  const r = await api(owner, "GET", `/reports/sales-summary?b_id=${A.b_id}&from=${today}&to=${today}`);
  status(r, 200);
  return r.data;
};
const shelf = async () => {
  const res = await api(owner, "GET", `/branch_products?b_id=${A.b_id}`);
  status(res, 200);
  return Number((res.data.data ?? res.data).find((x) => x.Bpro_id === bproId).pro_quantity);
};
// Read straight from the drawer arithmetic: GET /cash/session hides the figures
// without the drawer PIN, which t5 sets.
const drawer = () => sessionTotals(pool, sessionId);

section("setup");
await t("a dish at 300 on the menu, and the cashier's open drawer", async () => {
  const cat = await api(owner, "POST", "/categories", { cat_name: `${stamp}_T41` });
  status(cat, 201);
  const pro = await api(owner, "POST", "/products", { pro_name: "ZZQA T41 Kottu", pro_qty: 50, pro_price: 300, cat_id: cat.data.cat_id, com_id: A.com_id });
  status(pro, 201);
  const bp = await api(owner, "POST", "/branch_products", {
    B_id: A.b_id, pro_id: pro.data.pro_id, pro_name: "ZZQA T41 Kottu", pro_shortname: "T41", pro_image: "placeholder.png",
    pro_des: "t41", cat_id: cat.data.cat_id, pro_price: 300, pro_quantity: 40,
  });
  status(bp, 201);
  bproId = bp.data.Bpro_id;
  // Straight in, like t33: /cash/session/open needs the drawer PIN.
  const { rows: [s] } = await pool.query(
    `INSERT INTO "CASH_SESSION" (b_id, opened_by, opening_float, status) VALUES ($1, $2, 1000, 'open') RETURNING session_id`,
    [A.b_id, A.cashier.u_id]);
  sessionId = s.session_id;
});

section("a reason is required");
await t("a complimentary sale with no reason is refused", async () => {
  const res = await sale({ payment_method: "complimentary" });
  status(res, 400);
  ok(/reason|who is it for/i.test(res.data.error || ""), res.data.error);
  const blank = await sale({ payment_method: "complimentary", comp_reason: "   " });
  status(blank, 400);
});

section("free of charge, but recorded");
let before, comp, stockBefore, drawerBefore, sheetBefore;
await t("baselines", async () => {
  before = await summary();
  sheetBefore = await sheetToday();
  stockBefore = await shelf();
  drawerBefore = await drawer();
});

await t("with a reason it is taken as a real order at full price", async () => {
  const res = await sale({ payment_method: "complimentary", comp_reason: "  ZZQA owner's guest  " }, 2);
  status(res, 201);
  comp = res.data.data;
  eq(comp.payment_method, "complimentary");
  eq(comp.comp_reason, "ZZQA owner's guest", "trimmed");
  eq(Number(comp.or_totalCostWtax), 600, "the value given away is kept");
  eq(comp.or_status, "completed");
  eq(Number(comp.u_id), Number(A.cashier.u_id), "who rang it up");
  eq(comp.session_id, null, "no drawer: nothing was collected");
  eq(res.data.items.length, 1);
  eq(Number(res.data.items[0].unit_price), 300, "items keep their normal price");
});

await t("stock goes out, as for any sale", async () => {
  eq(await shelf(), stockBefore - 2);
});

await t("it is not revenue, not owed, and not in the drawer", async () => {
  const s = await summary();
  eq(+(s.revenue.restaurant - before.revenue.restaurant).toFixed(2), 0, "not revenue");
  eq(+(s.by_department.restaurant.paid_at_till - before.by_department.restaurant.paid_at_till).toFixed(2), 0, "not takings");
  eq(+(s.receivables.credit_outstanding - before.receivables.credit_outstanding).toFixed(2), 0, "not owed");
  eq(s.restaurant_orders - before.restaurant_orders, 0, "not a paid order");
  const d = await drawer();
  eq(d.cash_sales, drawerBefore.cash_sales, "no cash in the drawer for it");
  eq(d.non_cash_sales, drawerBefore.non_cash_sales, "not a card sale either");
  eq(d.total_orders, drawerBefore.total_orders, "not on the shift at all");
});

await t("Reports show it on its own line, with count and value", async () => {
  const s = await summary();
  eq(s.by_department.restaurant.complimentary.orders - before.by_department.restaurant.complimentary.orders, 1);
  eq(+(s.by_department.restaurant.complimentary.value - before.by_department.restaurant.complimentary.value).toFixed(2), 600);
});

await t("the Sales Summary sheet shows it beside the day, not in its total", async () => {
  const sh = await sheetToday();
  const day = sh.days.find((d) => d.day === today);
  const was = sheetBefore.days.find((d) => d.day === today);
  eq(+(day.complimentary - was.complimentary).toFixed(2), 600);
  eq(day.complimentary_orders - was.complimentary_orders, 1);
  eq(+(day.total - was.total).toFixed(2), 0, "TOTAL unchanged");
  eq(+(sh.totals.complimentary - sheetBefore.totals.complimentary).toFixed(2), 600);
});

await t("the transactions ledger does not list it as money in", async () => {
  const tx = await api(owner, "GET", `/reports/transactions?b_id=${A.b_id}&from=${today}&to=${today}`);
  status(tx, 200);
  ok(!tx.data.transactions.some((x) => x.or_id === comp.or_id), "no money came in for it");
});

await t("it cannot be refunded — nothing was paid", async () => {
  const r = await api(owner, "GET", `/orders/${comp.or_id}/refunds`);
  status(r, 200);
  ok(/free of charge/i.test(r.data.blocked || ""), r.data.blocked);
});

await t("the activity log says it was complimentary, and why", async () => {
  // Written after the response, without waiting: give it a moment.
  let rows = [];
  for (let i = 0; i < 20 && !rows.length; i++) {
    ({ rows } = await pool.query(
      `SELECT summary FROM "ACTIVITY_LOG" WHERE entity = 'order' AND entity_id = $1 AND action = 'create'`, [comp.or_id]));
    if (!rows.length) await new Promise((r) => setTimeout(r, 100));
  }
  eq(rows.length, 1);
  ok(/COMPLIMENTARY/.test(rows[0].summary) && rows[0].summary.includes("ZZQA owner's guest"), rows[0].summary);
});

section("an open bill given free at the till");
await t("a kitchen ticket settled as complimentary is free too", async () => {
  n += 1;
  const kot = await api(cashier, "POST", "/orders/with-items", {
    order: {
      or_tax: 0, or_totalcost: 300, or_totalCostWtax: 300, or_status: "pending", or_type: "dine-in",
      u_id: A.cashier.u_id, b_id: A.b_id, client_ref: `${tag}-t41-${n}`,
    },
    items: [{ Bpro_id: bproId, pro_quantity: 1, unit_price: 300 }],
  });
  status(kot, 201);
  const id = kot.data.data.or_id;
  const mid = await summary();
  status(await api(cashier, "PATCH", `/orders/${id}/status`, { status: "preparing" }), 200);
  const body = {
    or_tax: 0, or_totalcost: 300, or_totalCostWtax: 300, or_status: "completed", or_type: "dine-in",
    u_id: A.cashier.u_id, b_id: A.b_id, payment_method: "complimentary",
  };
  status(await api(cashier, "PUT", `/orders/${id}`, body), 400, "no reason");
  const res = await api(cashier, "PUT", `/orders/${id}`, { ...body, comp_reason: "ZZQA birthday cake" });
  status(res, 200);
  eq(res.data.data.payment_method, "complimentary");
  eq(res.data.data.comp_reason, "ZZQA birthday cake");
  eq(res.data.data.session_id, null, "no drawer");
  const s = await summary();
  eq(+(s.revenue.restaurant - mid.revenue.restaurant).toFixed(2), 0);
  eq(+(s.by_department.restaurant.complimentary.value - mid.by_department.restaurant.complimentary.value).toFixed(2), 300);
});

section("a manager's approval, once a PIN is set");
await t("with an approval PIN set, a cashier needs it", async () => {
  status(await api(owner, "PUT", "/security/approval-pin", { pin: PIN }), 200);
  const none = await sale({ payment_method: "complimentary", comp_reason: "ZZQA staff meal" });
  status(none, 403);
  ok(/approval PIN is required/i.test(none.data.error || ""), none.data.error);
  status(await sale({ payment_method: "complimentary", comp_reason: "ZZQA staff meal", approval_pin: "000000" }), 403);
  const yes = await sale({ payment_method: "complimentary", comp_reason: "ZZQA staff meal", approval_pin: PIN });
  status(yes, 201);
  eq(Number(yes.data.data.comp_approved_by), Number(A.owner.u_id), "who approved it");
});

await t("a cash sale still needs no PIN", async () => {
  const res = await sale({ payment_method: "cash" });
  status(res, 201);
  eq(res.data.data.comp_reason, null);
  eq(Number(res.data.data.session_id), Number(sessionId), "a cash sale goes in the drawer");
});

await t("the manager is their own approval", async () => {
  n += 1;
  const res = await api(owner, "POST", "/orders/with-items", {
    order: {
      or_tax: 0, or_totalcost: 300, or_totalCostWtax: 300, or_status: "completed", or_type: "takeaway",
      u_id: A.owner.u_id, b_id: A.b_id, client_ref: `${tag}-t41-${n}`,
      payment_method: "complimentary", comp_reason: "ZZQA tasting",
    },
    items: [{ Bpro_id: bproId, pro_quantity: 1, unit_price: 300 }],
  });
  status(res, 201);
  eq(Number(res.data.data.comp_approved_by), Number(A.owner.u_id));
});

section("cleanup");
await t("the PIN and the drawer are removed", async () => {
  status(await api(owner, "DELETE", "/security/approval-pin"), 200);
  await pool.query(`UPDATE "CASH_SESSION" SET status = 'closed', closed_at = NOW(), closed_by = $2 WHERE session_id = $1`, [sessionId, A.cashier.u_id]);
});

await finish("t41-complimentary.mjs");

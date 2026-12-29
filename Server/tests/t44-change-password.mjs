// t44-change-password.mjs — the Change Password form in User Management.
//
// The form sends the new password and nothing else. An administrator may change
// their own, another administrator's and the staff's. Nobody may reach above
// themselves or into another property, the old password stops working, and no
// password ever comes back from the server or lands on the activity log.
import { ctx, api, pool, t, eq, ok, status, section, finish } from "./lib.mjs";

const { A, B, stamp } = await ctx();
const owner = A.owner.token;
const row = async (id) => (await pool.query('SELECT * FROM "User" WHERE u_id = $1', [id])).rows[0];
const login = (u_email, u_pw) => api(null, "POST", "/auth/login", { u_email, u_pw });
const without = ({ u_pw, ...rest }) => rest;

const second = (await pool.query(
  `INSERT INTO "User" (u_fname, u_lname, u_email, u_pw, u_connumber, role_id, u_status, "B_id", com_id)
   VALUES ($1, 'Second', $2, 'x', '0112223344', 1, TRUE, $3, $4) RETURNING u_id, u_email`,
  [stamp, `${stamp}_second@example.test`.toLowerCase(), A.b_id, A.com_id],
)).rows[0];

section("Administrators");

await t("an administrator sees the administrators of the property, never a password", async () => {
  const r = await api(owner, "GET", "/users");
  status(r, 200);
  const ids = r.data.map((u) => u.u_id);
  ok(ids.includes(A.owner.u_id) && ids.includes(second.u_id), "both administrators should be there");
  ok(!ids.includes(B.owner.u_id), "another property's administrator must not be");
  ok(r.data.every((u) => !("u_pw" in u)), "no password in the list");
});

await t("changes their own: the new one signs in, nothing else on the account moves", async () => {
  const before = await row(A.owner.u_id);
  const r = await api(owner, "PUT", `/users/${A.owner.u_id}`, { u_pw: "First-pass-1" });
  status(r, 200);
  ok(!("u_pw" in r.data), "no password in the answer");
  status(await login(A.owner.email, "First-pass-1"), 200);
  eq(without(await row(A.owner.u_id)), without(before), "the rest of the account");
});

await t("changes it again: the old one stops working", async () => {
  status(await api(owner, "PUT", `/users/${A.owner.u_id}`, { u_pw: "Second-pass-2" }), 200);
  status(await login(A.owner.email, "First-pass-1"), 401);
  status(await login(A.owner.email, "Second-pass-2"), 200);
});

await t("sets one for another administrator who forgot theirs; the phone number stays", async () => {
  status(await api(owner, "PUT", `/users/${second.u_id}`, { u_pw: "Helped-out-3" }), 200);
  status(await login(second.u_email, "Helped-out-3"), 200);
  eq((await row(second.u_id)).u_connumber, "0112223344", "phone");
});

await t("what is kept is scrambled, not the password", async () => {
  const kept = (await row(second.u_id)).u_pw;
  ok(kept.startsWith("$2") && !kept.includes("Helped-out-3"), "should be a bcrypt hash");
});

section("Staff");

await t("sets one for a cashier, who keeps their role", async () => {
  status(await api(owner, "PUT", `/users/${A.cashier.u_id}`, { u_pw: "Till-pass-4" }), 200);
  const r = await login(A.cashier.email, "Till-pass-4");
  status(r, 200);
  eq(Number(r.data.user.role_id), 3, "role");
});

section("Refused");

await t("too short", async () => {
  status(await api(owner, "PUT", `/users/${A.owner.u_id}`, { u_pw: "short" }), 400);
  status(await login(A.owner.email, "Second-pass-2"), 200);
});

await t("staff with no access to User Management", async () => {
  status(await api(A.waiter.token, "PUT", `/users/${A.waiter.u_id}`, { u_pw: "Waiter-pass-5" }), 403);
});

await t("a cashier who was given User Management cannot set any password, their own included", async () => {
  const grants = `/users/${A.cashier.u_id}/capabilities`;
  const put = (id, body) => api(A.cashier.token, "PUT", `/users/${id}`, body);
  status(await api(owner, "PUT", grants, { capabilities: ["user_management"] }), 200);
  status(await api(A.cashier.token, "GET", "/users"), 200, "the grant should be in force");
  const waiterBefore = await row(A.waiter.u_id);

  status(await put(A.owner.u_id, { u_pw: "Taken-over-6" }), 403, "administrator");
  status(await put(A.waiter.u_id, { u_pw: "Taken-over-6" }), 403, "waiter");
  status(await put(A.waiter.u_id, { u_fname: "Renamed", u_pw: "Taken-over-6" }), 403, "hidden among other changes");
  status(await put(A.cashier.u_id, { u_pw: "Taken-over-6" }), 403, "their own");
  eq(await row(A.waiter.u_id), waiterBefore, "the waiter's account");
  status(await login(A.owner.email, "Second-pass-2"), 200);
  status(await login(A.cashier.email, "Till-pass-4"), 200);

  // What the permission is for still works.
  status(await put(A.waiter.u_id, { u_connumber: "0771234567" }), 200, "a phone number");
  eq((await row(A.waiter.u_id)).u_connumber, "0771234567", "phone");
  status(await api(owner, "PUT", grants, { capabilities: [] }), 200);
});

await t("an administrator of another property", async () => {
  status(await api(B.owner.token, "PUT", `/users/${A.owner.u_id}`, { u_pw: "Next-door-7" }), 404);
  status(await login(A.owner.email, "Second-pass-2"), 200);
});

section("Activity log");

await t("says the password was reset, and never what it is", async () => {
  await new Promise((r) => setTimeout(r, 500));
  const { rows } = await pool.query(
    `SELECT summary, details::text AS details FROM "ACTIVITY_LOG" WHERE entity = 'user' AND b_id = $1`, [A.b_id]);
  ok(rows.some((r) => /reset the password/.test(r.summary)), "should be on the log");
  ok(!rows.some((r) => /-pass-|Helped-out/.test(r.summary + r.details)), "the password must not be");
});

await pool.query('DELETE FROM "User" WHERE u_id = $1', [second.u_id]).catch(() => {});
await finish("t44-change-password.mjs");

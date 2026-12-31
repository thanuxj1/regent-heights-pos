import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import AppShell from "../../components/AppShell";
import { useAuth } from "../../context/AuthContext";
import {
  getBookingById, getBookingFolio, getAvailability, checkInBooking, checkOutBooking,
  postFolioItem, deleteFolioItem, addBookingPayment, cancelBooking, getBookingConfirmation,
  getGuests, getAgents, getGuestById, updateGuest, getBranchById, getStayPolicy, getMealPlans,
  deleteBookingWithPin, getDiscountApproval, removeBookingPayment, extendBookingStay,
} from "../../services/api";
import { printGuestRegistration } from "../../utils/printGuestRegistration";
import { readImageFile } from "../../utils/readImageFile";
import { BookingFormModal } from "./Bookings";
import {
  card, input, label, btn, badge, th, td,
  modalWrap, modalBox, errorBox, money, dmy, ymd, initials, STATUS_STYLE,
} from "./ui";
import { printElement } from "../../utils/printElement";
import { saveFile, canShareFiles, shareFile, safeFilename } from "../../utils/documentFile";
import { confirmationPdf, confirmationImage, loadLogo } from "../../utils/confirmationDocument";
import { DOCUMENT_LOGO, hideIfMissing } from "../../brand";

const SOURCE_LABEL = {
  room: "Room", meal: "Meal Plan", restaurant: "Restaurant", bar: "Bar",
  laundry: "Laundry", minibar: "Minibar", tax: "Tax", discount: "Discount",
  payment: "Payment", late_checkout: "Late Check-Out", transport: "Transport", misc: "Other",
};

/** Do this booking's rooms have different meal plans (one room BB, another HB)? */
const hasMixedPlans = (bk) => {
  const rooms = bk?.rooms || [];
  return rooms.length > 1 && new Set(rooms.map(r => r.meal_plan_id ?? 0)).size > 1;
};

export default function BookingDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const branchId = user?.b_id ?? user?.B_id ?? null;

  const [booking, setBooking] = useState(null);
  const [folio, setFolio] = useState(null);
  const [avail, setAvail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const [assignments, setAssignments] = useState({});
  const [freeing, setFreeing] = useState(null);
  // Optional. A plan may already be on the booking; the desk can still pick or
  // change one here, since the guest may only decide when they arrive.
  const [mealPlans, setMealPlans] = useState([]);
  const [selectedMealPlanId, setSelectedMealPlanId] = useState("");
  const folioRef = useRef(null);
  const printFolio = () =>
    printElement(folioRef.current, { title: `Folio ${booking?.booking_ref ?? ""}` });
  const [showCharge, setShowCharge]   = useState(false);
  const [showPayment, setShowPayment] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [editing, setEditing] = useState(null); // { guests, agents } once loaded, while the form is open
  // A guest in house staying longer: a new check-out date, and the extra nights
  // go on the bill. Edit Booking can't move the dates once the bill is open.
  const [extending, setExtending] = useState(null); // { date, busy, error }

  // Delete a booking made by mistake (Administrators only; the server checks
  // again). A reason always; the PIN only once the owner has set one.
  const isAdministrator = [1, 2, 6].includes(Number(user?.role_id));
  const [deleting, setDeleting] = useState(null); // { reason, pin, pinNeeded, busy, error }
  const openDelete = async () => {
    setDeleting({ reason: "", pin: "", pinNeeded: false, busy: false, error: "" });
    let pinNeeded = true;
    try { pinNeeded = Boolean((await getDiscountApproval())?.pin_needed); } catch { /* ask for it */ }
    setDeleting((d) => d && { ...d, pinNeeded });
  };
  // Remove a payment entered by mistake (wrong method, wrong amount, twice).
  const [removingPay, setRemovingPay] = useState(null); // { payment, reason, pin, pinNeeded, busy, error }
  const openRemovePayment = async (payment) => {
    setRemovingPay({ payment, reason: "", pin: "", pinNeeded: false, busy: false, error: "" });
    let pinNeeded = true;
    try { pinNeeded = Boolean((await getDiscountApproval())?.pin_needed); } catch { /* ask for it */ }
    setRemovingPay((d) => d && { ...d, pinNeeded });
  };
  // Take a charge off the bill: the same reason and PIN as a discount or a void.
  const [removingItem, setRemovingItem] = useState(null); // { item, reason, pin, pinNeeded, busy, error }
  const openRemoveItem = async (item) => {
    setRemovingItem({ item, reason: "", pin: "", pinNeeded: !isAdministrator, busy: false, error: "" });
    if (!isAdministrator) return; // front desk always needs a manager's PIN
    let pinNeeded = true;
    try { pinNeeded = Boolean((await getDiscountApproval())?.pin_needed); } catch { /* ask for it */ }
    setRemovingItem((d) => d && { ...d, pinNeeded });
  };
  const confirmRemoveItem = async (e) => {
    e.preventDefault();
    const reason = removingItem.reason.trim();
    if (reason.length < 3) { setRemovingItem({ ...removingItem, error: "Write why this charge is being removed." }); return; }
    if (removingItem.pinNeeded && !/^\d{4,8}$/.test(removingItem.pin)) { setRemovingItem({ ...removingItem, error: "Enter the PIN (4 to 8 digits)." }); return; }
    setRemovingItem({ ...removingItem, busy: true, error: "" });
    try {
      await deleteFolioItem(id, removingItem.item.item_id, { reason, pin: removingItem.pin });
      setRemovingItem(null);
      setError("");
      load();
    } catch (err) {
      setRemovingItem((d) => d && { ...d, busy: false, pin: "",
        error: err?.response?.data?.message || err?.response?.data?.error || "Could not remove the charge" });
    }
  };
  // The guest is not paying (the owner's friend, say): what is owed is given
  // free, with a reason, and the guest is checked out in the same step.
  const openFree = async () => {
    setFreeing({ reason: "", pin: "", pinNeeded: true, busy: false, error: "" });
    if (!isAdministrator) return; // front desk always needs a manager's PIN
    let pinNeeded = true;
    try { pinNeeded = Boolean((await getDiscountApproval())?.pin_needed); } catch { /* ask for it */ }
    setFreeing((d) => d && { ...d, pinNeeded });
  };
  const confirmFree = async (e) => {
    e.preventDefault();
    const reason = freeing.reason.trim();
    if (reason.length < 3) { setFreeing({ ...freeing, error: "Write who it is for, or why it is free." }); return; }
    if (freeing.pinNeeded && !/^\d{4,8}$/.test(freeing.pin)) { setFreeing({ ...freeing, error: "Enter the PIN (4 to 8 digits)." }); return; }
    setFreeing({ ...freeing, busy: true, error: "" });
    try {
      await checkOutBooking(id, { comp_reason: reason, pin: freeing.pin });
      setFreeing(null);
      setError("");
      load();
    } catch (err) {
      setFreeing((d) => d && { ...d, busy: false, pin: "",
        error: err?.response?.data?.message || err?.response?.data?.error || "Could not check the guest out" });
    }
  };
  const confirmRemovePayment = async (e) => {
    e.preventDefault();
    const reason = removingPay.reason.trim();
    if (reason.length < 3) { setRemovingPay({ ...removingPay, error: "Write why this payment is being removed." }); return; }
    if (removingPay.pinNeeded && !/^\d{4,8}$/.test(removingPay.pin)) { setRemovingPay({ ...removingPay, error: "Enter the PIN (4 to 8 digits)." }); return; }
    setRemovingPay({ ...removingPay, busy: true, error: "" });
    try {
      await removeBookingPayment(id, removingPay.payment.bp_id, { reason, pin: removingPay.pin });
      setRemovingPay(null);
      setError(""); // e.g. an old "balance must be settled" from a check-out tried before this
      load();
    } catch (err) {
      setRemovingPay((d) => d && { ...d, busy: false, pin: "",
        error: err?.response?.data?.message || err?.response?.data?.error || "Could not remove the payment" });
    }
  };

  const confirmDelete = async (e) => {
    e.preventDefault();
    const reason = deleting.reason.trim();
    if (reason.length < 3) { setDeleting({ ...deleting, error: "Write why this booking is being deleted." }); return; }
    if (deleting.pinNeeded && !/^\d{4,8}$/.test(deleting.pin)) { setDeleting({ ...deleting, error: "Enter the PIN (4 to 8 digits)." }); return; }
    setDeleting({ ...deleting, busy: true, error: "" });
    try {
      await deleteBookingWithPin(id, { reason, pin: deleting.pin });
      navigate("/hotel/bookings");
    } catch (err) {
      setDeleting((d) => d && { ...d, busy: false, pin: "",
        error: err?.response?.data?.message || err?.response?.data?.error || "Could not delete the booking" });
    }
  };

  // Guest Registration — the paper form the guest signs at check-in
  // (passport/ID, next destination, chauffeur, payment method) covers GUEST
  // fields nothing else in the app surfaces. Loaded once the booking names
  // its guest_id; saved back through the same updateGuest every other guest
  // edit uses.
  const [guest, setGuest] = useState(null);
  const [guestForm, setGuestForm] = useState(null);
  const [branchName, setBranchName] = useState("");
  // The paper folio's letterhead needs more than the name — address and a
  // way to reach the property, same as any hotel bill a guest walks away with.
  const [branch, setBranch] = useState(null);
  useEffect(() => {
    if (!branchId) return;
    getBranchById(branchId).then(b => {
      setBranchName(b?.B_name || b?.b_name || "");
      setBranch(b || null);
    }).catch(() => {});
  }, [branchId]);
  const [stayPolicy, setStayPolicy] = useState(null);
  useEffect(() => { getStayPolicy().then(setStayPolicy).catch(() => {}); }, []);
  useEffect(() => { getMealPlans({ active: 1 }).then(setMealPlans).catch(() => {}); }, []);
  const [guestSaving, setGuestSaving] = useState(false);
  const [guestSaved, setGuestSaved] = useState(false);
  const docFileRef = useRef(null);
  const [docUploadError, setDocUploadError] = useState("");
  // A passport photo taken at the desk is easy to get wrong — bad light, a
  // thumb over a corner, out of focus — and a 120×80 crop won't show that.
  // Full size, the desk can actually tell whether it's worth keeping.
  const [viewingDoc, setViewingDoc] = useState(false);
  useEffect(() => {
    if (!booking?.guest_id) return;
    getGuestById(booking.guest_id).then(g => { setGuest(g); setGuestForm(g); }).catch(() => {});
  }, [booking?.guest_id]);
  const guestField = (k, v) => { setGuestForm(f => ({ ...f, [k]: v })); setGuestSaved(false); };
  const handleDocUpload = async (file) => {
    if (!file) return;
    setDocUploadError("");
    try {
      // 2000px keeps passport text legible; the profile-photo default (512) does not.
      guestField("id_document", await readImageFile(file, { maxWidth: 2000 }));
    } catch (err) { setDocUploadError(err.message); }
  };
  const saveGuestRegistration = async () => {
    setGuestSaving(true); setError("");
    try {
      const fields = ["passport_nic", "passport_issue_date", "passport_expiry_date", "date_of_birth",
        "address", "company", "guest_status", "chauffeur_name", "chauffeur_phone", "next_destination",
        "id_document"];
      const changed = {};
      fields.forEach(f => { if ((guestForm[f] || "") !== (guest[f] || "")) changed[f] = guestForm[f]; });
      if (Object.keys(changed).length) {
        const saved = await updateGuest(booking.guest_id, changed);
        setGuest(saved); setGuestForm(saved);
      }
      setGuestSaved(true);
    } catch (err) {
      setError(err?.response?.data?.message || "Could not save guest registration details");
    } finally { setGuestSaving(false); }
  };
  const doPrintGuestRegistration = () => {
    // The desk may have already picked a room in the dropdown above without
    // clicking Check In yet (registration is usually filled in first) — that
    // pick lives only in local state until check-in saves it, so the form
    // would otherwise print "TBD" even though a room's already decided.
    const roomNumberById = {};
    (avail?.room_types || []).forEach(t => {
      [...(t.available_rooms || []), ...(t.unavailable_rooms || [])].forEach(r => {
        if (r.room_number) roomNumberById[r.room_id] = r.room_number;
      });
    });
    const rooms = (booking.rooms || []).map(br => {
      const pendingId = assignments[br.booking_room_id];
      return (!br.room_number && pendingId && roomNumberById[pendingId])
        ? { ...br, room_number: roomNumberById[pendingId] }
        : br;
    });
    // The meal plan chosen on this screen if there is one (it may not be saved
    // yet — it posts at check-in), otherwise the one already on the booking.
    const picked = mealPlans.find((p) => String(p.plan_id) === String(selectedMealPlanId));
    const mealPlan = picked
      ? { plan_name: picked.plan_name, plan_code: picked.plan_code }
      : (booking.plan_name || booking.plan_code ? { plan_name: booking.plan_name, plan_code: booking.plan_code } : null);
    printGuestRegistration({ branchName, booking: { ...booking, rooms }, guest: guestForm || guest || {}, stayPolicy, mealPlan });
  };

  const load = useCallback(async () => {
    try {
      const b = await getBookingById(id);
      setBooking(b);
      // Rooms on different plans keep them; the one-plan picker below is for a
      // booking whose rooms all share a plan (or have none).
      setSelectedMealPlanId((prev) => hasMixedPlans(b) ? "" : (prev || (b.meal_plan_id ? String(b.meal_plan_id) : "")));
      if (["checked_in", "checked_out"].includes(b.status)) {
        try { setFolio(await getBookingFolio(id)); } catch { setFolio(null); }
      } else {
        setFolio(null);
      }
    } catch (err) {
      setError(err?.response?.data?.message || "Could not load booking");
    } finally { setLoading(false); }
  }, [id]);

  useEffect(() => { load(); }, [load]);
  // Which rooms are actually free for THIS booking's dates — a real
  // date-range overlap check (the same one Bookings.jsx uses to build the
  // booking form), not just "is nobody in it right now". exclude_booking
  // means this booking's own current rooms count as free for itself.
  useEffect(() => {
    if (!branchId || !booking?.check_in_date || !booking?.check_out_date) return;
    getAvailability({
      b_id: branchId, check_in: ymd(booking.check_in_date), check_out: ymd(booking.check_out_date),
      exclude_booking: booking.booking_id,
    }).then(setAvail).catch(() => {});
  }, [branchId, booking?.booking_id, booking?.check_in_date, booking?.check_out_date]);

  const run = async (name, fn) => {
    setBusy(name); setError("");
    try { await fn(); await load(); }
    catch (err) { setError(err?.response?.data?.message || `${name} failed`); }
    finally { setBusy(""); }
  };

  // A stay that ends today but was never checked in (the desk forgot on arrival)
  // comes back asking to be confirmed; on OK it is sent again as a late check-in.
  const doCheckIn = () => run("check-in", async () => {
    const payload = {
      room_assignments: Object.entries(assignments).map(([booking_room_id, room_id]) => ({
        booking_room_id: Number(booking_room_id), room_id: Number(room_id),
      })),
      ...(selectedMealPlanId ? { meal_plan_id: Number(selectedMealPlanId) } : {}),
    };
    try {
      await checkInBooking(id, payload);
    } catch (err) {
      const data = err?.response?.data;
      if (!data?.late_check_in) throw err;
      const ok = confirm(`${data.message}\n\nOK = check the guest in now.\nCancel = go back.`);
      if (!ok) return;
      await checkInBooking(id, { ...payload, late_check_in: true });
    }
  });

  // A late fee the guest was never told about is a complaint at the desk, so it
  // is quoted and confirmed before it is charged — and can be waived instead.
  const doCheckOut = async (waiveLate = false) => {
    const late = folio?.late_checkout;
    if (!waiveLate && late?.amount > 0) {
      const ok = confirm(
        `${late.reason}.\n\nLate check-out fee: ${money(late.amount)}\n\n` +
        `OK = add it to the bill.\nCancel = go back (you can waive it instead).`
      );
      if (!ok) return;
    }
    const extra = waiveLate ? { waive_late_fee: true } : {};
    const balance = (folio?.balance_due ?? 0) + (waiveLate ? 0 : (late?.amount || 0));
    if (balance > 0.01) {
      const ok = confirm(
        `Outstanding balance is ${money(balance)}.\n\n` +
        `OK = record it as settled in cash now.\n` +
        `Cancel = go back and take payment separately.`
      );
      if (!ok) return;
      return run("check-out", () => checkOutBooking(id, { ...extra, settle_amount: balance, method: "cash" }));
    }
    return run("check-out", () => checkOutBooking(id, extra));
  };

  // The form needs the guest list (to fill in the guest's own details) and the agents.
  const openEdit = async () => {
    setError("");
    try {
      const [g, a] = await Promise.all([getGuests(), getAgents({ b_id: branchId })]);
      setEditing({ guests: g, agents: a });
    } catch (err) { setError(err?.response?.data?.message || "Could not open the booking for editing"); }
  };

  const confirmExtend = async (e) => {
    e.preventDefault();
    if (!extending.date) { setExtending({ ...extending, error: "Pick the new check-out date." }); return; }
    setExtending({ ...extending, busy: true, error: "" });
    try {
      await extendBookingStay(id, extending.date);
      setExtending(null);
      setError("");
      load();
    } catch (err) {
      setExtending((d) => d && { ...d, busy: false,
        error: err?.response?.data?.message || err?.response?.data?.error || "Could not extend the stay" });
    }
  };

  const openConfirmation = async () => {
    setError("");
    try {
      setConfirmation(await getBookingConfirmation(id));
      setShowConfirm(true);
    } catch (err) { setError(err?.response?.data?.message || "Could not build confirmation"); }
  };

  if (loading) {
    return (
      <AppShell title="Booking">
        <div style={{ textAlign: "center", padding: 60, color: "#94A3B8" }}>Loading…</div>
      </AppShell>
    );
  }
  if (!booking) {
    return (
      <AppShell title="Booking">
        <div style={errorBox}>{error || "Booking not found"}</div>
      </AppShell>
    );
  }

  const st = STATUS_STYLE[booking.status] || {};
  const balance = folio ? folio.balance_due : Number(booking.grand_total || 0) - Number(booking.paid_total || 0);
  const canCheckIn  = ["confirmed", "tentative"].includes(booking.status);
  const canCheckOut = booking.status === "checked_in";
  // Extend Stay: the earliest new check-out is the day after the current one,
  // and never before tomorrow (a guest already past their date stays tonight).
  const shiftDay = (d, n) => { const x = new Date(`${d}T00:00:00`); x.setDate(x.getDate() + n); return ymd(x); };
  const extendFrom = (() => {
    const next = shiftDay(ymd(booking.check_out_date), 1);
    const tomorrow = shiftDay(ymd(new Date()), 1);
    return next > tomorrow ? next : tomorrow;
  })();
  // Every physically free room of the type, offered for assignment — including
  // one only "unavailable" because another type-only reservation is also
  // counting on it (blocked_by.status === "reserved"). That guest hasn't been
  // given a room either, so nothing is actually double-booked by offering it
  // here too; the desk just sees a warning on it (below) rather than having it
  // silently withheld. A room whose guest is still physically checked in stays
  // excluded — that one's a real clash, not an accounting one.
  const freeRooms = (bookingRoom) => {
    const t = avail?.room_types.find(t => t.room_type_id === bookingRoom.room_type_id);
    if (!t) return [];
    const alsoNeeded = (t.unavailable_rooms || []).filter(r => r.blocked_by?.status === "reserved");
    return [...t.available_rooms, ...alsoNeeded]
      .sort((a, b) => a.room_number.localeCompare(b.room_number, undefined, { numeric: true }));
  };
  // Every BOOKING_ROOM row needs a room_id before Check In is allowed — the
  // server already refuses otherwise; this just stops the click before an
  // API round trip finds out.
  const allRoomsAssigned = (booking.rooms || []).every(br => (assignments[br.booking_room_id] ?? br.room_id));

  return (
    <AppShell title={`Booking ${booking.booking_ref}`}>
          <button onClick={() => navigate("/hotel/bookings")} style={{ ...btn("ghost"), marginBottom: 16 }}>← All bookings</button>

          {error && <div style={errorBox}>{error}</div>}

          {/* Header card */}
          <div style={{ ...card, padding: 24, marginBottom: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 20, flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: 16 }}>
                <div style={{ width: 56, height: 56, borderRadius: "50%", background: "#1565C0", color: "#fff",
                              display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 20, flexShrink: 0 }}>
                  {initials(booking.guest_name)}
                </div>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ fontSize: 20, fontWeight: 700, color: "#1E293B" }}>{booking.guest_name || "Guest"}</span>
                    <span style={badge(st)}>{st.label || booking.status}</span>
                  </div>
                  <div style={{ fontSize: 13, color: "#64748B", marginTop: 4 }}>
                    {booking.guest_phone && <>📞 {booking.guest_phone} &nbsp;</>}
                    {booking.guest_email && <>✉️ {booking.guest_email} &nbsp;</>}
                    {booking.guest_country && <>🌍 {booking.guest_country}</>}
                  </div>
                  <div style={{ fontSize: 13, color: "#475569", marginTop: 6 }}>
                    <strong>{dmy(booking.check_in_date)}</strong> → <strong>{dmy(booking.check_out_date)}</strong>
                    <span style={{ color: "#94A3B8" }}> · {booking.nights} night(s) · {booking.adults} adult(s)
                      {booking.children ? `, ${booking.children} child(ren)` : ""}
                      {hasMixedPlans(booking) ? " · meal plan per room" : (booking.plan_name ? ` · ${booking.plan_name}` : "")}</span>
                  </div>
                  {booking.special_requests && (
                    <div style={{ fontSize: 12, color: "#B45309", marginTop: 6, fontStyle: "italic" }}>
                      ★ {booking.special_requests}
                    </div>
                  )}
                  {booking.agent_name && (
                    <div style={{ fontSize: 12, color: "#6B21A8", marginTop: 4 }}>Referred by {booking.agent_name}</div>
                  )}
                </div>
              </div>

              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 11, color: "#94A3B8", textTransform: "uppercase", letterSpacing: 1 }}>Balance Due</div>
                <div style={{ fontSize: 26, fontWeight: 700, color: balance > 0.01 ? "#DC2626" : "#059669" }}>{money(balance)}</div>
                <div style={{ fontSize: 12, color: "#64748B" }}>of {money(folio ? folio.total_charges : booking.grand_total)}</div>
              </div>
            </div>

            {folio?.late_checkout?.late && !folio.late_checkout.already_charged && (
              <div style={{ marginTop: 18, padding: "12px 14px", borderRadius: 8,
                            background: folio.late_checkout.amount > 0 ? "#FFFBEB" : "#F8FAFC",
                            border: `1px solid ${folio.late_checkout.amount > 0 ? "#FDE68A" : "#E2E8F0"}`,
                            fontSize: 12.5, color: folio.late_checkout.amount > 0 ? "#92400E" : "#64748B", lineHeight: 1.6 }}>
                <strong>
                  {folio.late_checkout.hours_late > 0
                    ? `${folio.late_checkout.hours_late}h past check-out`
                    : `${folio.late_checkout.minutes_late} min past check-out`}
                </strong>
                {" "}(due out by {folio.late_checkout.pretty_time}). {folio.late_checkout.reason}.
                {folio.late_checkout.amount > 0 && (
                  <>
                    {" "}A fee of <strong>{money(folio.late_checkout.amount)}</strong> will be added at check-out.
                    <button onClick={() => doCheckOut(true)} disabled={busy === "check-out"}
                      style={{ ...btn("ghost"), marginLeft: 10, padding: "4px 10px", fontSize: 12 }}>
                      Waive &amp; check out
                    </button>
                  </>
                )}
              </div>
            )}

            <div style={{ display: "flex", gap: 10, marginTop: 20, flexWrap: "wrap" }}>
              <button onClick={openConfirmation} style={btn("ghost")}>📄 Confirmation</button>
              {["tentative", "confirmed", "checked_in"].includes(booking.status) && (
                <button onClick={openEdit} style={btn("ghost")}>✎ Edit Booking</button>
              )}
              {canCheckIn && (
                <button onClick={doCheckIn} disabled={busy === "check-in" || !allRoomsAssigned} style={btn("success")}
                  title={allRoomsAssigned ? "" : "Assign every room below first"}>
                  {busy === "check-in" ? "Checking in…" : "✓ Check In"}
                </button>
              )}
              {/* A payment isn't tied to the folio (that doesn't exist until check-in
                  creates it) — it's just money against the booking, so there's no
                  reason a deposit taken over the phone, or paid at the desk while
                  registration is being filled in, has to wait for Check In first. */}
              {["tentative", "confirmed", "checked_in"].includes(booking.status) && (
                <button onClick={() => setShowPayment(true)} style={btn("ghost")}>+ Payment</button>
              )}
              {/* Money still owed after the guest has left: a payment removed to correct it,
                  or one nobody entered. There was no way back to a zero balance. */}
              {booking.status === "checked_out" && balance > 0.01 && (
                <button onClick={() => setShowPayment(true)} style={btn("success")}>Settle Balance</button>
              )}
              {canCheckOut && (
                <>
                  <button onClick={() => setExtending({ date: extendFrom, busy: false, error: "" })} style={btn("ghost")}>📅 Extend Stay</button>
                  <button onClick={() => setShowCharge(true)} style={btn("ghost")}>+ Post Charge</button>
                  <button onClick={() => doCheckOut(false)} disabled={busy === "check-out"} style={btn("warn")}>
                    {busy === "check-out" ? "Checking out…" : "→ Check Out"}
                  </button>
                  {balance > 0.01 && (
                    <button onClick={openFree} disabled={busy === "check-out"} style={btn("ghost")}>🎁 Check Out Free</button>
                  )}
                </>
              )}
              {["confirmed", "tentative"].includes(booking.status) && (
                <button
                  onClick={() => {
                    const reason = prompt("Cancellation reason (optional):");
                    if (reason !== null) run("cancel", () => cancelBooking(id, reason));
                  }}
                  style={btn("danger")}>Cancel Booking</button>
              )}
              {isAdministrator && !["checked_in", "checked_out"].includes(booking.status) && (
                <button onClick={openDelete} style={{ ...btn("ghost"), color: "#B91C1C", borderColor: "#FECACA" }}>
                  🗑 Delete Booking
                </button>
              )}
            </div>
          </div>

          {deleting && (
            <div style={modalWrap}>
              <form onSubmit={confirmDelete} style={modalBox(440)}>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#1E293B" }}>Delete booking {booking.booking_ref}?</h3>
                <p style={{ margin: "6px 0 12px", fontSize: 13, color: "#64748B", lineHeight: 1.5 }}>
                  {booking.guest_name || "Guest"} · {dmy(booking.check_in_date)} → {dmy(booking.check_out_date)} · {money(booking.grand_total)}
                  {Number(booking.paid_total) > 0 ? ` · ${money(booking.paid_total)} paid` : ""}
                </p>
                <div style={{ fontSize: 12, color: "#92400E", background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 8, padding: "8px 10px", marginBottom: 14, lineHeight: 1.5 }}>
                  The booking and {Number(booking.paid_total) > 0 ? "the payments taken for it are" : "everything on it is"} removed:
                  it leaves the calendar, Transactions, the reports and the cash drawer. Use <strong>Cancel Booking</strong> instead
                  if the guest pulled out and you are keeping their deposit. Your name and the reason go in the Activity Log.
                </div>
                <label style={{ ...label, marginBottom: 4 }}>Reason</label>
                <input autoFocus value={deleting.reason} maxLength={200} placeholder="e.g. entered twice"
                  onChange={(e) => setDeleting({ ...deleting, reason: e.target.value })} style={{ ...input, marginBottom: 12 }} />
                {deleting.pinNeeded && (
                  <>
                    <label style={{ ...label, marginBottom: 4 }}>PIN</label>
                    <input type="password" inputMode="numeric" autoComplete="off" value={deleting.pin}
                      onChange={(e) => setDeleting({ ...deleting, pin: e.target.value.replace(/\D/g, "").slice(0, 8) })}
                      style={{ ...input, letterSpacing: 4 }} />
                  </>
                )}
                {deleting.error && <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600, color: "#B91C1C" }}>{deleting.error}</div>}
                <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
                  <button type="button" onClick={() => setDeleting(null)} disabled={deleting.busy} style={{ ...btn("ghost"), flex: 1 }}>Keep it</button>
                  <button type="submit" disabled={deleting.busy} style={{ ...btn("danger"), flex: 1, opacity: deleting.busy ? 0.6 : 1 }}>
                    {deleting.busy ? "Deleting…" : "Delete booking"}
                  </button>
                </div>
              </form>
            </div>
          )}

          {extending && (() => {
            const outDay = ymd(booking.check_out_date);
            const minDate = extendFrom;
            const extra = extending.date
              ? Math.round((new Date(`${extending.date}T00:00:00`) - new Date(`${outDay}T00:00:00`)) / 86400000) : 0;
            const perNight = (booking.rooms || []).reduce((s, r) => s + Number(r.rate_per_night || 0), 0);
            const roomPart = perNight * Math.max(extra, 0);
            const taxPct = Number(booking.tax_pct || 0);
            return (
              <div style={modalWrap}>
                <form onSubmit={confirmExtend} style={modalBox(440)}>
                  <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#1E293B" }}>Extend stay</h3>
                  <p style={{ margin: "6px 0 14px", fontSize: 13, color: "#64748B", lineHeight: 1.5 }}>
                    {booking.guest_name || "Guest"} · due out <strong>{dmy(booking.check_out_date)}</strong>
                    {(booking.rooms || []).some(r => r.room_number) ? ` · Room ${(booking.rooms || []).map(r => r.room_number).filter(Boolean).join(", ")}` : ""}
                  </p>
                  <label style={{ ...label, marginBottom: 4 }}>New check-out date</label>
                  <input type="date" autoFocus min={minDate} value={extending.date}
                    onChange={(e) => setExtending({ ...extending, date: e.target.value, error: "" })}
                    style={{ ...input, marginBottom: 8 }} />
                  {/* Not sure how long they'll stay? Add a night at a time, each morning. */}
                  <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                    {[1, 2, 3].map((n) => {
                      const d = shiftDay(minDate, n - 1);
                      const on = extending.date === d;
                      return (
                        <button key={n} type="button" onClick={() => setExtending({ ...extending, date: d, error: "" })}
                          style={{ ...btn("ghost"), flex: 1, padding: "6px 0", fontSize: 12.5,
                                   ...(on ? { background: "#EFF6FF", borderColor: "#93C5FD", color: "#1E40AF", fontWeight: 700 } : {}) }}>
                          to {dmy(`${d}T00:00:00`).replace(/ \d{4}$/, "")}
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ fontSize: 12, color: "#64748B", marginBottom: 12, lineHeight: 1.5 }}>
                    Not sure when they'll leave? Add one night now, and again each morning they stay.
                  </div>
                  {extra > 0 && (
                    <div style={{ fontSize: 12.5, color: "#1E40AF", background: "#EFF6FF", border: "1px solid #BFDBFE",
                                  borderRadius: 8, padding: "8px 10px", lineHeight: 1.6 }}>
                      <strong>{extra} extra night{extra === 1 ? "" : "s"}</strong> {extra === 1 ? "goes" : "go"} on the bill: room {money(roomPart)}
                      {taxPct > 0 ? ` + ${taxPct}% tax` : ""}
                      {Number(booking.meal_charges) > 0 ? ", the meal plan" : ""}
                      {Number(booking.person_charges) > 0 ? ", extra guests" : ""}
                      {booking.discount_pct != null && Number(booking.discount_pct) > 0 ? `, less ${Number(booking.discount_pct)}%` : ""}.
                      The room is kept for the guest until then.
                    </div>
                  )}
                  {extending.error && <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600, color: "#B91C1C" }}>{extending.error}</div>}
                  <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
                    <button type="button" onClick={() => setExtending(null)} disabled={extending.busy} style={{ ...btn("ghost"), flex: 1 }}>Cancel</button>
                    <button type="submit" disabled={extending.busy || extra < 1} style={{ ...btn("success"), flex: 1, opacity: extending.busy || extra < 1 ? 0.6 : 1 }}>
                      {extending.busy ? "Extending…" : "Extend stay"}
                    </button>
                  </div>
                </form>
              </div>
            );
          })()}

          {/* Room assignment (pre check-in) */}
          {canCheckIn && (
            <div style={{ ...card, padding: 20, marginBottom: 20 }}>
              <div style={{ fontWeight: 700, fontSize: 14, color: "#1E293B", marginBottom: 12 }}>Room Assignment</div>
              {(booking.rooms || []).map(br => {
                const t = avail?.room_types.find(t => t.room_type_id === br.room_type_id);
                const free = freeRooms(br);
                // The reservation only ever promised a room *type* — a same-day
                // turnover counted toward it (see the booking form), but that
                // specific room is still occupied until the outgoing guest is
                // actually checked out. An empty dropdown with no explanation
                // reads as broken; say what it's actually waiting on.
                const stillOccupied = free.length === 0 && !br.room_number
                  ? t?.unavailable_rooms?.find(r => r.blocked_by?.status === "checked_in")
                  : null;
                // Other confirmed/tentative bookings of this same category, over
                // overlapping dates, that also need a room of this type but — same
                // as this booking — haven't been assigned a specific one yet. No
                // room is actually "theirs"; the server just has to hold back that
                // many rooms so assigning this one doesn't leave them with none.
                const otherReserved = !br.room_number
                  ? (t?.unavailable_rooms || []).filter(r => r.blocked_by?.status === "reserved")
                  : [];
                return (
                <div key={br.booking_room_id} style={{ marginBottom: 10 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 220px", gap: 12, alignItems: "center" }}>
                    <div style={{ fontSize: 13, color: "#475569" }}>
                      <strong>{br.type_name}</strong> · {money(br.rate_per_night)}/night
                      {br.room_number && <span style={{ color: "#059669" }}> — assigned Room {br.room_number}</span>}
                    </div>
                    <select
                      value={assignments[br.booking_room_id] ?? br.room_id ?? ""}
                      onChange={e => setAssignments(a => ({ ...a, [br.booking_room_id]: e.target.value }))}
                      style={input}>
                      <option value="">Select room…</option>
                      {/* No option is marked individually — which of the free rooms is
                          "at risk" is arbitrary (either could end up assigned to the
                          other reservation below), so singling one out would just be
                          misleading. The one warning below covers all of them. */}
                      {free.map(r => (
                        <option key={r.room_id} value={r.room_id}>
                          Room {r.room_number}{r.floor ? ` · Floor ${r.floor}` : ""}{r.hk_status ? ` · ${r.hk_status}` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  {stillOccupied && (
                    <div style={{ fontSize: 11.5, color: "#B45309", marginTop: 4 }}>
                      ⚠ {stillOccupied.blocked_by.guest_name} is still in Room {stillOccupied.room_number} — check them out to free it up.
                    </div>
                  )}
                  {!stillOccupied && otherReserved.length > 0 && (
                    <div style={{ fontSize: 11.5, color: "#B45309", marginTop: 4 }}>
                      ⚠ {otherReserved.map(r => r.blocked_by.guest_name).join(", ")} also {otherReserved.length > 1 ? "have" : "has"} a booking needing a {br.type_name} room these dates — make sure one's left for them.
                    </div>
                  )}
                </div>
                );
              })}
              <div style={{ fontSize: 12, color: "#94A3B8", marginTop: 8, marginBottom: 14 }}>
                Every room must be assigned before check-in. Charges post to the folio automatically at check-in.
              </div>

              <label style={{ ...label, marginBottom: 4 }}>Meal Plan (optional)</label>
              {hasMixedPlans(booking) && (
                <div style={{ fontSize: 12, color: "#475569", background: "#F8FAFC", borderRadius: 8, padding: "8px 12px", marginBottom: 8 }}>
                  Each room has its own plan, billed as quoted:
                  {(booking.rooms || []).map((r, i) => (
                    <div key={r.booking_room_id ?? i} style={{ marginTop: 2 }}>
                      • {r.type_name}{r.room_number ? ` (Room ${r.room_number})` : ` #${i + 1}`}: <strong>{r.meal_plan_id ? (r.meal_plan_name || "Meal plan") : "Room Only"}</strong>
                    </div>
                  ))}
                  <div style={{ marginTop: 4, color: "#94A3B8" }}>Choosing a plan below puts that one on every room instead.</div>
                </div>
              )}
              <select value={selectedMealPlanId} onChange={(e) => setSelectedMealPlanId(e.target.value)} style={input}>
                <option value="">{hasMixedPlans(booking) ? "Keep each room's own plan" : "None — Room Only"}</option>
                {mealPlans.map((p) => (
                  <option key={p.plan_id} value={p.plan_id}>
                    {p.plan_name} ({p.plan_code}){(Number(p.supplement_per_adult) > 0 || Number(p.supplement_per_child) > 0)
                      ? ` — ${money(p.supplement_per_adult)}/adult, ${money(p.supplement_per_child)}/child`
                      : ""}
                  </option>
                ))}
              </select>
              {selectedMealPlanId && (
                <div style={{ fontSize: 12, color: "#94A3B8", marginTop: 6 }}>
                  {String(booking.meal_plan_id || "") === String(selectedMealPlanId)
                    ? "Already on this booking — posted to the folio at the price quoted when it was booked."
                    : <>Posted to the folio as one line, for {booking.adults} adult(s){booking.children ? ` and ${booking.children} child(ren)` : ""} × {booking.nights} night(s).</>}
                </div>
              )}
            </div>
          )}

          {/* Guest Registration — collected at check-in, when the guest is
              actually here with their passport/ID in hand. Prints the
              hotel's paper registration form for the guest to sign. */}
          {canCheckIn && guestForm && (
            <div style={{ ...card, padding: 20, marginBottom: 20 }}>
              <div style={{ fontWeight: 700, fontSize: 14, color: "#1E293B", marginBottom: 4 }}>Guest Registration</div>
              <div style={{ fontSize: 12, color: "#94A3B8", marginBottom: 14 }}>
                Fill this in from the guest's passport/ID at the desk, then print the registration form for them to sign.
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <label style={label}>Passport / NIC
                  <input value={guestForm.passport_nic || ""} onChange={e => guestField("passport_nic", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={label}>Date of Birth
                  <input type="date" value={ymd(guestForm.date_of_birth)} onChange={e => guestField("date_of_birth", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={label}>Passport Issue Date
                  <input type="date" value={ymd(guestForm.passport_issue_date)} onChange={e => guestField("passport_issue_date", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={label}>Passport Expiry Date
                  <input type="date" value={ymd(guestForm.passport_expiry_date)} onChange={e => guestField("passport_expiry_date", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={{ ...label, gridColumn: "1 / -1" }}>Home Address
                  <input value={guestForm.address || ""} onChange={e => guestField("address", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={label}>Company
                  <input value={guestForm.company || ""} onChange={e => guestField("company", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={label}>Guest Status
                  <input value={guestForm.guest_status || ""} onChange={e => guestField("guest_status", e.target.value)} placeholder="e.g. VIP, Corporate, Regular" style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={label}>Next Destination
                  <input value={guestForm.next_destination || ""} onChange={e => guestField("next_destination", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={label}>Chauffeur's Name
                  <input value={guestForm.chauffeur_name || ""} onChange={e => guestField("chauffeur_name", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <label style={label}>Chauffeur's Number
                  <input value={guestForm.chauffeur_phone || ""} onChange={e => guestField("chauffeur_phone", e.target.value)} style={{ ...input, marginTop: 4 }} />
                </label>
                <div style={{ ...label, gridColumn: "1 / -1" }}>
                  <div>Passport / ID Scan</div>
                  <input
                    ref={docFileRef}
                    type="file"
                    accept="image/*"
                    style={{ display: "none" }}
                    onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; handleDocUpload(file); }}
                  />
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 6 }}>
                    {guestForm.id_document ? (
                      <img src={guestForm.id_document} alt="Passport / ID scan — click to view full size"
                        onClick={() => setViewingDoc(true)}
                        style={{ width: 120, height: 80, objectFit: "cover", borderRadius: 6, border: "1px solid #E2E8F0", cursor: "zoom-in" }} />
                    ) : (
                      <div style={{ width: 120, height: 80, borderRadius: 6, border: "1px dashed #CBD5E1",
                        display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#94A3B8" }}>
                        No scan yet
                      </div>
                    )}
                    <button type="button" onClick={() => docFileRef.current?.click()} style={btn("ghost")}>
                      {guestForm.id_document ? "Replace" : "Upload"}
                    </button>
                    {guestForm.id_document && (
                      <button type="button" onClick={() => guestField("id_document", "")} style={btn("ghost")}>Remove</button>
                    )}
                  </div>
                  {docUploadError && <div style={{ color: "#DC2626", fontSize: 12, marginTop: 4 }}>{docUploadError}</div>}
                </div>
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 14, alignItems: "center" }}>
                <button type="button" onClick={saveGuestRegistration} disabled={guestSaving} style={btn("primary")}>
                  {guestSaving ? "Saving…" : "Save Guest Details"}
                </button>
                <button type="button" onClick={doPrintGuestRegistration} style={btn("ghost")}>🖨 Print Guest Registration Form</button>
                {guestSaved && <span style={{ fontSize: 12, color: "#059669", fontWeight: 600 }}>Saved ✓</span>}
              </div>
            </div>
          )}

          {/* Folio */}
          {folio && (
            <div ref={folioRef} className="folio-doc" style={{ ...card, overflow: "hidden", marginBottom: 20 }}>
              {/* Staff view — unchanged, this is what the desk works from on screen. */}
              <div className="no-print" style={{ padding: "14px 20px", borderBottom: "1px solid #F1F5F9", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 700, fontSize: 14, color: "#1E293B" }}>
                  Guest Folio <span style={{ color: "#94A3B8", fontWeight: 400 }}>#{folio.folio_id} · {folio.status}</span>
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <span style={{ fontSize: 12, color: "#94A3B8" }}>
                    Restaurant orders charged to this room appear here automatically
                  </span>
                  <button onClick={printFolio} style={btn("ghost")}>Print Bill</button>
                </div>
              </div>

              {/* Letterhead — print only. Same header the Booking Confirmation
                  uses, so the two documents this property hands a guest read
                  as one family: logo, hotel name and how to reach it on the
                  left; document type and reference details on the right;
                  one solid rule underneath, not a dashboard card's
                  title-and-subtitle. */}
              <div className="print-only folio-letterhead" style={{ display: "none", padding: "20px 20px 0" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start",
                              borderBottom: "2px solid #1E293B", paddingBottom: 10, marginBottom: 16 }}>
                  <div>
                    <img src={DOCUMENT_LOGO} alt="" onError={hideIfMissing}
                      style={{ height: 68, width: "auto", maxWidth: 240, objectFit: "contain", objectPosition: "left center",
                               marginBottom: 10, display: "block" }} />
                    <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: 0.3 }}>
                      {(branchName || "Hotel").toUpperCase()}
                    </div>
                    <div style={{ fontSize: 10, color: "#64748B", marginTop: 3, lineHeight: 1.5 }}>
                      {branch?.B_address || ""}
                      {branch?.B_email ? <><br />{branch.B_email}</> : null}
                      {branch?.B_conNo ? ` | Phone: ${branch.B_conNo}` : ""}
                    </div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>GUEST FOLIO</div>
                    <div style={{ fontSize: 11, marginTop: 6 }}>
                      <strong>Booking Ref:</strong> {booking.booking_ref}
                    </div>
                    <div style={{ fontSize: 11 }}>
                      <strong>Guest:</strong> {booking.guest_name}
                    </div>
                    <div style={{ fontSize: 11 }}>
                      <strong>Stay:</strong> {dmy(booking.check_in_date)} → {dmy(booking.check_out_date)}
                    </div>
                  </div>
                </div>
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr style={{ background: "#F8FAFC" }}>
                  {["Date", "Type", "Description", "Qty", "Unit", "Amount"].map(h => (
                    <th key={h} className={["Qty", "Unit", "Amount"].includes(h) ? "folio-num" : undefined} style={th}>{h}</th>
                  ))}
                  {/* Never printed — this table doubles as the paper bill, and a
                      guest's copy must not carry a "delete this charge" button. */}
                  <th className="no-print" style={th}></th>
                </tr></thead>
                <tbody>
                  {folio.items.map(i => (
                    <tr key={i.item_id} style={{ borderTop: "1px solid #F1F5F9" }}>
                      <td style={td}>{dmy(i.item_date)}</td>
                      <td style={td}><span className="folio-badge" style={badge({ bg: "#F1F5F9", fg: "#475569" })}>{SOURCE_LABEL[i.source] || i.source}</span></td>
                      <td style={{ ...td, color: "#1E293B" }}>{i.description}</td>
                      <td className="folio-num" style={td}>{Number(i.qty)}</td>
                      <td className="folio-num" style={td}>{money(i.unit_price)}</td>
                      <td className="folio-num" style={{ ...td, fontWeight: 700, color: Number(i.amount) < 0 ? "#059669" : "#1E293B" }}>{money(i.amount)}</td>
                      <td className="no-print" style={td}>
                        {folio.status === "open" && (
                          <button onClick={() => openRemoveItem(i)} style={btn("danger")}>Del</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr style={{ background: "#F8FAFC", borderTop: "2px solid #E2E8F0" }}>
                    <td colSpan={5} style={{ ...td, fontWeight: 700, color: "#1E293B", textAlign: "right" }}>Total Charges</td>
                    <td className="folio-num" style={{ ...td, fontWeight: 700, color: "#1E293B" }}>{money(folio.total_charges)}</td>
                    <td className="no-print" />
                  </tr>
                  <tr style={{ background: "#F8FAFC" }}>
                    <td colSpan={5} style={{ ...td, textAlign: "right" }}>Total Paid</td>
                    <td className="folio-num folio-paid" style={{ ...td, color: "#059669", fontWeight: 600 }}>{money(folio.total_paid)}</td>
                    <td className="no-print" />
                  </tr>
                  <tr style={{ background: "#F8FAFC", borderTop: "2px solid #CBD5E1" }}>
                    <td colSpan={5} style={{ ...td, fontWeight: 700, color: "#1E293B", textAlign: "right", fontSize: 15 }}>Balance Due</td>
                    <td className={`folio-num ${folio.balance_due > 0.01 ? "folio-balance-due" : "folio-paid"}`}
                      style={{ ...td, fontWeight: 700, fontSize: 15, color: folio.balance_due > 0.01 ? "#DC2626" : "#059669" }}>
                      {money(folio.balance_due)}
                    </td>
                    <td className="no-print" />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {/* Payments */}
          {(booking.payments || []).length > 0 && (
            <div style={{ ...card, overflow: "hidden" }}>
              <div style={{ padding: "14px 20px", borderBottom: "1px solid #F1F5F9", fontWeight: 700, fontSize: 14, color: "#1E293B" }}>
                Payments
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr style={{ background: "#F8FAFC" }}>
                  {["Date", "Kind", "Method", "Reference", "Amount", ...(isAdministrator ? [""] : [])].map((h, i) => <th key={h || i} style={th}>{h}</th>)}
                </tr></thead>
                <tbody>
                  {booking.payments.map(p => (
                    <tr key={p.bp_id} style={{ borderTop: "1px solid #F1F5F9" }}>
                      <td style={td}>
                        {dmy(p.paid_at)}
                        <span style={{ color: "#94A3B8", marginLeft: 6 }}>
                          {new Date(p.paid_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </td>
                      <td style={{ ...td, textTransform: "capitalize" }}>{p.kind}</td>
                      <td style={{ ...td, textTransform: "capitalize" }}>{String(p.method || "").replace(/_/g, " ")}</td>
                      <td style={td}>{p.reference || "—"}</td>
                      <td style={{ ...td, fontWeight: 700, color: p.kind === "refund" ? "#DC2626" : "#059669" }}>
                        {p.kind === "refund" ? "-" : ""}{money(p.amount)}
                      </td>
                      {isAdministrator && (
                        <td style={{ ...td, textAlign: "right" }}>
                          <button onClick={() => openRemovePayment(p)}
                            style={{ ...btn("ghost"), padding: "4px 10px", fontSize: 12, color: "#B91C1C", borderColor: "#FECACA" }}>
                            Remove
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

      {viewingDoc && guestForm?.id_document && (
        <div style={modalWrap} onClick={() => setViewingDoc(false)}>
          <div style={{ maxWidth: "90vw", maxHeight: "90vh" }} onClick={e => e.stopPropagation()}>
            <img src={guestForm.id_document} alt="Passport / ID scan"
              style={{ maxWidth: "90vw", maxHeight: "80vh", display: "block", borderRadius: 8, boxShadow: "0 10px 40px rgba(0,0,0,0.4)" }} />
            <button type="button" onClick={() => setViewingDoc(false)}
              style={{ ...btn("ghost"), marginTop: 10, width: "100%" }}>Close</button>
          </div>
        </div>
      )}
      {showCharge   && <ChargeModal  onClose={() => setShowCharge(false)}  onSave={async (p) => { await postFolioItem(id, p); setShowCharge(false); setError(""); load(); }} />}
      {showPayment  && <PaymentModal balance={balance} onClose={() => setShowPayment(false)} onSave={async (p) => { await addBookingPayment(id, p); setShowPayment(false); setError(""); load(); }} />}
      {freeing && (
        <div style={modalWrap}>
          <form onSubmit={confirmFree} style={modalBox(420)}>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#1E293B" }}>Check out free of charge?</h3>
            <p style={{ margin: "6px 0 12px", fontSize: 13, color: "#64748B", lineHeight: 1.5 }}>
              {booking.guest_name || "Guest"} · <strong>{money(balance)}</strong> will be given free
              {Number(folio?.total_paid) > 0 ? ` · the ${money(folio.total_paid)} already paid stays` : ""}
            </p>
            <div style={{ fontSize: 12, color: "#92400E", background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 8, padding: "8px 10px", marginBottom: 14, lineHeight: 1.5 }}>
              For a guest who is not paying, such as a friend of the owner. It is not counted as sales or as cash in the drawer.
              The reason is printed on the bill; your name and who approved it go in the Activity Log.
            </div>
            <label style={{ ...label, marginBottom: 4 }}>Reason</label>
            <input autoFocus value={freeing.reason} maxLength={200} placeholder="e.g. owner's friend" autoComplete="off"
              onChange={(e) => setFreeing({ ...freeing, reason: e.target.value })} style={{ ...input, marginBottom: 12 }} />
            {freeing.pinNeeded && (
              <>
                <label style={{ ...label, marginBottom: 4 }}>{isAdministrator ? "PIN" : "Manager's approval PIN"}</label>
                <input type="password" inputMode="numeric" autoComplete="new-password" value={freeing.pin}
                  onChange={(e) => setFreeing({ ...freeing, pin: e.target.value.replace(/\D/g, "").slice(0, 8) })}
                  style={{ ...input, letterSpacing: 4 }} />
              </>
            )}
            {freeing.error && <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600, color: "#B91C1C" }}>{freeing.error}</div>}
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button type="button" onClick={() => setFreeing(null)} disabled={freeing.busy} style={{ ...btn("ghost"), flex: 1 }}>Go back</button>
              <button type="submit" disabled={freeing.busy} style={{ ...btn("warn"), flex: 1, opacity: freeing.busy ? 0.6 : 1 }}>
                {freeing.busy ? "Checking out…" : "Check out free"}
              </button>
            </div>
          </form>
        </div>
      )}
      {removingItem && (
        <div style={modalWrap}>
          <form onSubmit={confirmRemoveItem} style={modalBox(420)}>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#1E293B" }}>Remove this charge?</h3>
            <p style={{ margin: "6px 0 12px", fontSize: 13, color: "#64748B", lineHeight: 1.5 }}>
              {removingItem.item.description} · {money(removingItem.item.amount)} · {dmy(removingItem.item.item_date)}
            </p>
            <div style={{ fontSize: 12, color: "#92400E", background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 8, padding: "8px 10px", marginBottom: 14, lineHeight: 1.5 }}>
              For a charge put on the bill by mistake, or something the guest cancelled. It comes off what the guest owes —
              nothing needs refunding unless they had already paid for it. Your name, the reason and who approved it go in the Activity Log.
            </div>
            <label style={{ ...label, marginBottom: 4 }}>Reason</label>
            <input autoFocus value={removingItem.reason} maxLength={200} placeholder="e.g. guest cancelled the order"
              onChange={(e) => setRemovingItem({ ...removingItem, reason: e.target.value })} style={{ ...input, marginBottom: 12 }} />
            {removingItem.pinNeeded && (
              <>
                <label style={{ ...label, marginBottom: 4 }}>{isAdministrator ? "PIN" : "Manager's approval PIN"}</label>
                <input type="password" inputMode="numeric" autoComplete="off" value={removingItem.pin}
                  onChange={(e) => setRemovingItem({ ...removingItem, pin: e.target.value.replace(/\D/g, "").slice(0, 8) })}
                  style={{ ...input, letterSpacing: 4 }} />
              </>
            )}
            {removingItem.error && <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600, color: "#B91C1C" }}>{removingItem.error}</div>}
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button type="button" onClick={() => setRemovingItem(null)} disabled={removingItem.busy} style={{ ...btn("ghost"), flex: 1 }}>Keep it</button>
              <button type="submit" disabled={removingItem.busy} style={{ ...btn("danger"), flex: 1, opacity: removingItem.busy ? 0.6 : 1 }}>
                {removingItem.busy ? "Removing…" : "Remove charge"}
              </button>
            </div>
          </form>
        </div>
      )}
      {removingPay && (
        <div style={modalWrap}>
          <form onSubmit={confirmRemovePayment} style={modalBox(420)}>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#1E293B" }}>Remove this payment?</h3>
            <p style={{ margin: "6px 0 12px", fontSize: 13, color: "#64748B", lineHeight: 1.5 }}>
              {money(removingPay.payment.amount)} · {String(removingPay.payment.method || "").replace(/_/g, " ")} · {removingPay.payment.kind}
              {" · "}{dmy(removingPay.payment.paid_at)} {new Date(removingPay.payment.paid_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
            </p>
            <div style={{ fontSize: 12, color: "#92400E", background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 8, padding: "8px 10px", marginBottom: 14, lineHeight: 1.5 }}>
              For a payment entered by mistake — the wrong method, the wrong amount, or entered twice. It comes off the
              bill, Transactions, the reports and the cash drawer. Money really handed back to the guest is a <strong>refund</strong> instead.
              Your name and the reason go in the Activity Log.
            </div>
            <label style={{ ...label, marginBottom: 4 }}>Reason</label>
            <input autoFocus value={removingPay.reason} maxLength={200} placeholder="e.g. entered twice / wrong method"
              onChange={(e) => setRemovingPay({ ...removingPay, reason: e.target.value })} style={{ ...input, marginBottom: 12 }} />
            {removingPay.pinNeeded && (
              <>
                <label style={{ ...label, marginBottom: 4 }}>PIN</label>
                <input type="password" inputMode="numeric" autoComplete="off" value={removingPay.pin}
                  onChange={(e) => setRemovingPay({ ...removingPay, pin: e.target.value.replace(/\D/g, "").slice(0, 8) })}
                  style={{ ...input, letterSpacing: 4 }} />
              </>
            )}
            {removingPay.error && <div style={{ marginTop: 10, fontSize: 13, fontWeight: 600, color: "#B91C1C" }}>{removingPay.error}</div>}
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button type="button" onClick={() => setRemovingPay(null)} disabled={removingPay.busy} style={{ ...btn("ghost"), flex: 1 }}>Keep it</button>
              <button type="submit" disabled={removingPay.busy} style={{ ...btn("danger"), flex: 1, opacity: removingPay.busy ? 0.6 : 1 }}>
                {removingPay.busy ? "Removing…" : "Remove payment"}
              </button>
            </div>
          </form>
        </div>
      )}
      {showConfirm && confirmation && <ConfirmationModal data={confirmation} onClose={() => setShowConfirm(false)} />}
      {editing && (
        <BookingFormModal
          branchId={branchId}
          guests={editing.guests}
          agents={editing.agents}
          initial={booking}
          onClose={() => setEditing(null)}
          onCreated={() => { setEditing(null); load(); }}
        />
      )}
    </AppShell>
  );
}

// ─── Modals ──────────────────────────────────────────────────────────────────

function ChargeModal({ onClose, onSave }) {
  const [form, setForm] = useState({ source: "misc", description: "", qty: 1, unit_price: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e) => {
    e.preventDefault();
    if (!form.description.trim()) { setErr("Description is required"); return; }
    setBusy(true);
    try { await onSave({ ...form, qty: Number(form.qty), unit_price: Number(form.unit_price) }); }
    catch (ex) { setErr(ex?.response?.data?.message || "Could not post charge"); setBusy(false); }
  };

  return (
    <div style={modalWrap}><div style={modalBox(420)}>
      <h2 style={{ margin: "0 0 18px", fontSize: 18, fontWeight: 700, color: "#1E293B" }}>Post Charge to Folio</h2>
      {err && <div style={errorBox}>{err}</div>}
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <label style={label}>Type
          <select value={form.source} onChange={e => setForm(f => ({ ...f, source: e.target.value }))} style={{ ...input, marginTop: 4 }}>
            {["misc", "laundry", "transport", "minibar", "bar", "restaurant", "room"].map(s =>
              <option key={s} value={s}>{SOURCE_LABEL[s] || s}</option>)}
          </select>
        </label>
        <label style={label}>Description *
          <input value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
            placeholder="e.g. Laundry — 3 shirts" style={{ ...input, marginTop: 4 }} />
        </label>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label style={label}>Qty
            <input type="number" min={1} value={form.qty} onChange={e => setForm(f => ({ ...f, qty: e.target.value }))} style={{ ...input, marginTop: 4 }} />
          </label>
          <label style={label}>Unit Price
            <input type="number" min={0} step="0.01" value={form.unit_price}
              onChange={e => setForm(f => ({ ...f, unit_price: e.target.value }))} style={{ ...input, marginTop: 4 }} />
          </label>
        </div>
        <div style={{ fontSize: 13, color: "#64748B" }}>
          Amount: <strong style={{ color: "#1E293B" }}>{money(Number(form.qty || 0) * Number(form.unit_price || 0))}</strong>
        </div>
        <div style={{ display: "flex", gap: 12 }}>
          <button type="button" onClick={onClose} style={{ ...btn("ghost"), flex: 1, padding: 11 }}>Cancel</button>
          <button type="submit" disabled={busy} style={{ ...btn("primary"), flex: 1, padding: 11 }}>
            {busy ? "Posting…" : "Post Charge"}
          </button>
        </div>
      </form>
    </div></div>
  );
}

function PaymentModal({ balance, onClose, onSave }) {
  const [form, setForm] = useState({ amount: balance > 0 ? balance.toFixed(2) : "", method: "cash", kind: "settlement", reference: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  // Nothing owed: taking another payment would only put the guest in credit
  // (the server refuses it too). A refund is still allowed.
  const fullyPaid = balance <= 0.01;
  const tooMuch = form.kind !== "refund" && Number(form.amount) > Math.max(balance, 0) + 0.01;

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!(Number(form.amount) > 0)) { setErr("Amount must be greater than zero"); return; }
    if (tooMuch) {
      setErr(fullyPaid
        ? "This booking is already fully paid. If a payment was entered with the wrong method or amount, remove it from the Payments list and enter it again."
        : `Only ${money(balance)} is owed — this is more than the bill.`);
      return;
    }
    setBusy(true);
    try { await onSave({ ...form, amount: Number(form.amount) }); }
    catch (ex) { setErr(ex?.response?.data?.message || "Could not record payment"); setBusy(false); }
  };

  return (
    <div style={modalWrap}><div style={modalBox(400)}>
      <h2 style={{ margin: "0 0 6px", fontSize: 18, fontWeight: 700, color: "#1E293B" }}>Record Payment</h2>
      <div style={{ fontSize: 13, color: "#64748B", marginBottom: 18 }}>Outstanding balance: <strong>{money(balance)}</strong></div>
      {fullyPaid && form.kind !== "refund" && (
        <div style={{ fontSize: 13, color: "#065F46", background: "#ECFDF5", border: "1px solid #A7F3D0", borderRadius: 8, padding: "10px 12px", marginBottom: 14, lineHeight: 1.5 }}>
          <strong>This booking is fully paid.</strong> Nothing more needs to be taken. To fix a payment entered with the
          wrong method or amount, remove it from the Payments list below and enter it again.
        </div>
      )}
      {err && <div style={errorBox}>{err}</div>}
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <label style={label}>Amount *
          <input type="number" min={0.01} step="0.01" value={form.amount}
            onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} style={{ ...input, marginTop: 4 }} />
        </label>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label style={label}>Method
            <select value={form.method} onChange={e => setForm(f => ({ ...f, method: e.target.value }))} style={{ ...input, marginTop: 4 }}>
              {["cash", "card", "bank_transfer", "online", "voucher"].map(m => <option key={m} value={m}>{m.replace(/_/g, " ")}</option>)}
            </select>
          </label>
          <label style={label}>Kind
            <select value={form.kind} onChange={e => setForm(f => ({ ...f, kind: e.target.value }))} style={{ ...input, marginTop: 4 }}>
              {["advance", "settlement", "refund"].map(k => <option key={k} value={k}>{k}</option>)}
            </select>
          </label>
        </div>
        <label style={label}>Reference
          <input value={form.reference} onChange={e => setForm(f => ({ ...f, reference: e.target.value }))}
            placeholder="Receipt / transaction no." style={{ ...input, marginTop: 4 }} />
        </label>
        <div style={{ display: "flex", gap: 12 }}>
          <button type="button" onClick={onClose} style={{ ...btn("ghost"), flex: 1, padding: 11 }}>Cancel</button>
          <button type="submit" disabled={busy || (fullyPaid && form.kind !== "refund")}
            style={{ ...btn("success"), flex: 1, padding: 11, opacity: busy || (fullyPaid && form.kind !== "refund") ? 0.5 : 1 }}>
            {busy ? "Saving…" : "Record Payment"}
          </button>
        </div>
      </form>
    </div></div>
  );
}

function ConfirmationModal({ data, onClose }) {
  const [copied, setCopied] = useState(false);
  const b = data.booking;
  const hotel = data.hotel || {};
  // The hotel's own times and cancellation rule, and nothing else: until the
  // owner has saved their stay policy the server sends none, and none is printed.
  const inTime  = data.policy?.check_in_pretty  || null;
  const outTime = data.policy?.check_out_pretty || null;
  const cancelLine = data.policy?.cancellation_line || null;
  const policySet = Boolean(data.policy?.policy_saved);
  const paid = Number(b.paid_total || 0);
  const docRef = useRef(null);
  const ownTerms = String(data.policy?.extra_terms ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // Names are keyed in as they are said ("eden hazard", "premium"); a printed
  // letter should read properly. Only an all-lowercase word gets its capital, so
  // "McDonald" and "O'Neil" are left as typed.
  const properCase = (s) => String(s || "").replace(/\b[a-z][a-z'’-]*\b/g, (w) => w[0].toUpperCase() + w.slice(1));
  const guestName = properCase(b.guest_name);
  // Pax per room line: the guests seated in that room, not the whole party
  // repeated on every row. Older lines saved without a count fall back to the
  // booking's party, but only when it is the booking's only room.
  const roomPax = (r) => {
    const single = (b.rooms || []).length <= 1;
    const a = r.adults != null ? Number(r.adults) : (single ? Number(b.adults) : null);
    const c = r.children != null ? Number(r.children) : (single ? Number(b.children) : 0);
    if (a == null) return "—";
    return `${a} Adult${a === 1 ? "" : "s"}${c ? `, ${c} Child${c === 1 ? "" : "ren"}` : ""}`;
  };
  // Package / Plan per room line: the room's own plan. A line from before plans
  // went room by room (no meal_plan_id field at all) shows the booking's.
  const roomPlan = (r) => {
    if (!("meal_plan_id" in r)) return b.plan_name || "Room Only";
    return r.meal_plan_id ? (r.meal_plan_name || b.plan_name || "Meal plan") : "Room Only";
  };
  // A full timestamp, unlike a plain DATE column, needs no manual timezone
  // correction — the browser's own toLocaleString already converts it to
  // local time correctly.
  const fmtTime = (v) => new Date(v).toLocaleString("en-GB", {
    day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit",
  });

  // The confirmation as a file — a PDF or a picture of exactly this page — so the
  // guest gets the voucher itself, not a text message.
  const [making, setMaking] = useState("");
  const [fileNote, setFileNote] = useState("");
  const fileBase = safeFilename(`Booking confirmation ${b.booking_ref} - ${guestName || "Guest"}`);
  const shareable = canShareFiles();
  // The guest's chat with a short note; the PDF is attached by hand (WhatsApp Web
  // cannot be handed a file by a web page).
  const chatUrl = (() => {
    if (!data.whatsapp_url) return null;
    try {
      const u = new URL(data.whatsapp_url);
      u.searchParams.set("text", `Dear ${guestName || "Guest"}, please find your booking confirmation ${b.booking_ref} attached.`);
      return u.toString();
    } catch { return data.whatsapp_url; }
  })();
  // Exactly what the page above shows, as plain values for the PDF and the picture.
  const fileModel = (logo) => ({
    logo,
    hotelName: (hotel.B_name || "Hotel").toUpperCase(),
    hotelLines: [
      hotel.B_address,
      [hotel.B_email, hotel.B_conNo ? `Phone: ${hotel.B_conNo}` : null].filter(Boolean).join(" | "),
    ].filter(Boolean),
    ref: b.booking_ref,
    bookingDate: dmy(b.created_at),
    guestName: guestName || "Guest",
    hotelShort: hotel.B_name || "us",
    left: [
      ["Guest Name", guestName],
      ["Country / Region", b.guest_country],
      ["Email", b.guest_email],
      ["Arrival Time", b.arrival_time?.slice(0, 5)],
      ["Special Request", b.special_requests],
    ],
    right: [
      ["Check-In Date", dmy(b.check_in_date)],
      ["Check-Out Date", dmy(b.check_out_date)],
      ["No. of Nights", String(b.nights ?? "")],
      ...(b.checked_in_at ? [["Check-In Time", fmtTime(b.checked_in_at)]] : inTime ? [["Check-In Time", inTime]] : []),
      ...(b.checked_out_at ? [["Check-Out Time", fmtTime(b.checked_out_at)]] : outTime ? [["Check-Out Time", outTime]] : []),
    ],
    rooms: (b.rooms || []).map((r) => [
      `${properCase(r.type_name)}${r.room_number ? ` (Room ${r.room_number})` : ""}`,
      roomPax(r),
      "1",
      roomPlan(r),
      b.promotion || "None",
      money(r.rate_per_night),
    ]),
    totalDue: money(Number(b.grand_total) - paid),
    breakdown: [
      { k: "Total Room Charges", v: money(b.room_charges) },
      { k: `Room Charges Tax (${b.tax_pct}%)`, v: money(b.tax_amount) },
      ...(Number(b.person_charges) > 0 ? [{ k: "Extra Guest Charges", v: money(b.person_charges) }] : []),
      { k: "Inclusions Including Tax", v: money(b.meal_charges) },
      { k: "Extra Charges", v: money(b.extra_charges) },
      ...(Number(b.discount) > 0
        ? [{ k: b.discount_pct != null ? `Discount (${Number(b.discount_pct)}%)` : "Discount", v: money(-Number(b.discount)), red: true }]
        : []),
      { k: "Grand Total", v: money(b.grand_total), strong: true },
      { k: "Total Paid", v: money(paid) },
      { k: "Amount Due at Check-In", v: money(Number(b.grand_total) - paid), strong: true, red: true },
    ],
    terms: [
      inTime && outTime ? `Standard check-in time is ${inTime} and check-out time is ${outTime}.` : null,
      cancelLine ? `Cancellation policy: ${cancelLine}` : null,
      ...ownTerms,
    ].filter(Boolean),
  });

  const makeFile = async (kind, then) => {
    setMaking(kind); setFileNote("");
    try {
      const model = fileModel(await loadLogo(DOCUMENT_LOGO));
      const blob = kind === "image" ? await confirmationImage(model) : confirmationPdf(model);
      await then(blob, `${fileBase}.${kind === "image" ? "png" : "pdf"}`);
    } catch {
      setFileNote("The file could not be made. Use Print → Save as PDF instead.");
    } finally {
      setMaking("");
    }
  };
  const savePdf = () => makeFile("pdf", async (blob, name) => { saveFile(blob, name); setFileNote(`Saved "${name}" to Downloads.`); });
  const saveImage = () => makeFile("image", async (blob, name) => { saveFile(blob, name); setFileNote(`Saved "${name}" to Downloads.`); });
  const sharePdf = () => makeFile("pdf", async (blob, name) => {
    await shareFile(blob, name, { title: `Booking confirmation ${b.booking_ref}` });
  });
  const sendOnWhatsApp = () => {
    // Opened now, while the click still counts, so the browser does not block it.
    if (chatUrl) window.open(chatUrl, "_blank", "noopener");
    makeFile("pdf", async (blob, name) => {
      saveFile(blob, name);
      setFileNote(`"${name}" is in Downloads, and ${guestName || "the guest"}'s WhatsApp chat is open — drag the file into the chat (or use 📎) and send.`);
    });
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(data.whatsapp_text); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { /* clipboard blocked */ }
  };

  const L = ({ k, v }) => (
    <div style={{ display: "flex", gap: 8, fontSize: 12, padding: "2px 0" }}>
      <span style={{ color: "#64748B", minWidth: 108 }}>{k}</span>
      <span style={{ color: "#1E293B", fontWeight: 600 }}>{v || "—"}</span>
    </div>
  );
  const Money = ({ k, v, strong, red }) => (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12,
                  padding: strong ? "6px 0" : "3px 0",
                  borderTop: strong ? "1px solid #CBD5E1" : "none",
                  fontWeight: strong ? 700 : 400 }}>
      <span style={{ color: strong ? "#1E293B" : "#64748B" }}>{k}</span>
      <span style={{ color: red ? "#B91C1C" : "#1E293B", fontWeight: strong ? 700 : 600 }}>{money(v)}</span>
    </div>
  );

  return (
    <div style={modalWrap} className="print-root">
      <div style={modalBox(720)} className="print-area">

        <div className="no-print" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18 }}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#1E293B" }}>Booking Confirmation</h2>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 20, color: "#94A3B8", cursor: "pointer" }}>✕</button>
        </div>

        {!policySet && (
          <div className="no-print" style={{ ...errorBox, background: "#EFF6FF", borderColor: "#BFDBFE", color: "#1E40AF", marginBottom: 14 }}>
            Your check-in and check-out times and your cancellation rule aren't on this confirmation, because you haven't
            set them yet. <a href="/branch-admin/hotel-profile" style={{ color: "#1565C0", fontWeight: 600 }}>Set them in Hotel Profile → Stay policy</a>.
          </div>
        )}

        {/* The printed document. Mirrors the property's paper confirmation. */}
        <div ref={docRef} style={{ border: "1px solid #E2E8F0", borderRadius: 10, padding: 24, color: "#1E293B" }}>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start",
                        borderBottom: "2px solid #1E293B", paddingBottom: 10, marginBottom: 16 }}>
            <div>
              {/* The property's own mark, not the POS product logo. */}
              <img src={DOCUMENT_LOGO} alt="" onError={hideIfMissing}
                style={{ height: 68, width: "auto", maxWidth: 240, objectFit: "contain", objectPosition: "left center",
                         marginBottom: 10, display: "block" }} />
              <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: 0.3 }}>
                {(hotel.B_name || "Hotel").toUpperCase()}
              </div>
              <div style={{ fontSize: 10, color: "#64748B", marginTop: 3, lineHeight: 1.5 }}>
                {hotel.B_address || ""}
                {hotel.B_email ? <><br />{hotel.B_email}</> : null}
                {hotel.B_conNo ? ` | Phone: ${hotel.B_conNo}` : ""}
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 14, fontWeight: 700 }}>BOOKING CONFIRMATION</div>
              <div style={{ fontSize: 11, marginTop: 6 }}>
                <strong>Booking Ref:</strong> {b.booking_ref}
              </div>
              <div style={{ fontSize: 11 }}>
                <strong>Booking Date:</strong> {dmy(b.created_at)}
              </div>
            </div>
          </div>

          <div style={{ fontSize: 12, marginBottom: 16, lineHeight: 1.6 }}>
            Dear {guestName || "Guest"},<br />
            Thank you for choosing {hotel.B_name || "us"}. We are pleased to inform you that your
            reservation is <strong>CONFIRMED</strong> and your details are as follows:
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5, marginBottom: 6 }}>RESERVATION DETAILS</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 24px", marginBottom: 16 }}>
            <div>
              <L k="Guest Name" v={guestName} />
              <L k="Country / Region" v={b.guest_country} />
              <L k="Email" v={b.guest_email} />
              <L k="Arrival Time" v={b.arrival_time?.slice(0, 5)} />
              <L k="Special Request" v={b.special_requests} />
            </div>
            <div>
              <L k="Check-In Date" v={dmy(b.check_in_date)} />
              <L k="Check-Out Date" v={dmy(b.check_out_date)} />
              <L k="No. of Nights" v={b.nights} />
              {/* Once the guest has actually arrived/left, that real timestamp is
                  more useful than the property's standard policy time — this is
                  what settles a late-checkout dispute, not what was advertised
                  when the booking was made. */}
              {b.checked_in_at
                ? <L k="Check-In Time" v={fmtTime(b.checked_in_at)} />
                : (inTime && <L k="Check-In Time" v={inTime} />)}
              {b.checked_out_at
                ? <L k="Check-Out Time" v={fmtTime(b.checked_out_at)} />
                : (outTime && <L k="Check-Out Time" v={outTime} />)}
            </div>
          </div>

          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5, marginBottom: 6 }}>ROOM DETAILS</div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, marginBottom: 16 }}>
            <thead>
              <tr style={{ background: "#F1F5F9" }}>
                {["Room Type", "Pax", "Rooms", "Package / Plan", "Promotion", "Rate (LKR)"].map(h => (
                  <th key={h} style={{ padding: "6px 8px", textAlign: h === "Rate (LKR)" ? "right" : "left",
                                       fontWeight: 700, border: "1px solid #E2E8F0" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(b.rooms || []).map(r => (
                <tr key={r.booking_room_id}>
                  <td style={{ padding: "6px 8px", border: "1px solid #E2E8F0" }}>
                    {properCase(r.type_name)}{r.room_number ? ` (Room ${r.room_number})` : ""}
                  </td>
                  <td style={{ padding: "6px 8px", border: "1px solid #E2E8F0" }}>
                    {roomPax(r)}
                  </td>
                  <td style={{ padding: "6px 8px", border: "1px solid #E2E8F0" }}>1</td>
                  <td style={{ padding: "6px 8px", border: "1px solid #E2E8F0" }}>{roomPlan(r)}</td>
                  <td style={{ padding: "6px 8px", border: "1px solid #E2E8F0" }}>{b.promotion || "None"}</td>
                  <td style={{ padding: "6px 8px", border: "1px solid #E2E8F0", textAlign: "right" }}>
                    {money(r.rate_per_night)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, alignItems: "start" }}>
            <div style={{ border: "2px solid #1E293B", padding: "16px 12px", textAlign: "center" }}>
              <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.5 }}>TOTAL AMOUNT DUE</div>
              <div style={{ fontSize: 20, fontWeight: 700, marginTop: 6 }}>
                {money(Number(b.grand_total) - paid)}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5, marginBottom: 4 }}>
                RATE DETAILS BREAKDOWN
              </div>
              <Money k="Total Room Charges" v={b.room_charges} />
              <Money k={`Room Charges Tax (${b.tax_pct}%)`} v={b.tax_amount} />
              {Number(b.person_charges) > 0 && <Money k="Extra Guest Charges" v={b.person_charges} />}
              <Money k="Inclusions Including Tax" v={b.meal_charges} />
              <Money k="Extra Charges" v={b.extra_charges} />
              {Number(b.discount) > 0 && (
                <Money k={b.discount_pct != null ? `Discount (${Number(b.discount_pct)}%)` : "Discount"} v={-Number(b.discount)} red />
              )}
              <Money k="Grand Total" v={b.grand_total} strong />
              <Money k="Total Paid" v={paid} />
              <Money k="Amount Due at Check-In" v={Number(b.grand_total) - paid} strong red />
            </div>
          </div>

          {(inTime || outTime || cancelLine || ownTerms.length > 0) && (
            <div style={{ marginTop: 20, paddingTop: 12, borderTop: "1px solid #E2E8F0" }}>
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 5 }}>Terms &amp; Conditions / Stay Policies</div>
              <ol style={{ fontSize: 10, color: "#475569", lineHeight: 1.7, paddingLeft: 16, margin: 0 }}>
                {inTime && outTime && <li>Standard check-in time is {inTime} and check-out time is {outTime}.</li>}
                {cancelLine && <li>Cancellation policy: {cancelLine}</li>}
                {/* The hotel's own lines, written on the Hotel Profile page. */}
                {ownTerms.map((line, i) => <li key={i}>{line}</li>)}
              </ol>
            </div>
          )}
        </div>

        {!b.guest_phone && (
          <div className="no-print" style={{ ...errorBox, background: "#FEF9C3", borderColor: "#FDE68A", color: "#92400E", marginTop: 16, marginBottom: 0 }}>
            This guest has no phone number saved, so WhatsApp can't be opened. Add one to the guest profile, or copy the text and send it manually.
          </div>
        )}

        <div className="no-print" style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 16 }}>
          <button onClick={savePdf} disabled={!!making} style={{ ...btn("ghost"), flex: 1 }}>
            {making === "pdf" ? "Making PDF…" : "Save PDF"}
          </button>
          <button onClick={saveImage} disabled={!!making} style={{ ...btn("ghost"), flex: 1 }}>
            {making === "image" ? "Making image…" : "Save image"}
          </button>
          <button
            onClick={() => printElement(docRef.current, { title: `Confirmation ${b.booking_ref}` })}
            style={{ ...btn("ghost"), flex: 1 }}>Print</button>
          {shareable && (
            <button onClick={sharePdf} disabled={!!making} style={{ ...btn("ghost"), flex: 1 }}>Share…</button>
          )}
        </div>
        <div className="no-print" style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 10 }}>
          <button onClick={copy} style={{ ...btn("ghost"), flex: 1 }}>{copied ? "✓ Copied" : "Copy text"}</button>
          <button
            onClick={sendOnWhatsApp}
            disabled={!chatUrl || !!making}
            style={{ ...btn("success"), flex: 2, opacity: chatUrl ? 1 : 0.5, cursor: chatUrl ? "pointer" : "not-allowed" }}>
            Send PDF on WhatsApp
          </button>
        </div>
        {fileNote && (
          <div className="no-print" style={{ ...errorBox, background: "#ECFDF3", borderColor: "#ABEFC6", color: "#067647", marginTop: 10, marginBottom: 0 }}>
            {fileNote}
          </div>
        )}
        <div className="no-print" style={{ fontSize: 11, color: "#94A3B8", marginTop: 10, textAlign: "center" }}>
          Save PDF or Save image keeps this voucher as a file. Send PDF on WhatsApp opens the guest&apos;s chat and saves the PDF to attach.
        </div>
      </div>
    </div>
  );
}

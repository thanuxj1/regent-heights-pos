import React, { useMemo, useState, useEffect } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { FaPrint, FaTimes } from "react-icons/fa";
import { printReceipt } from "../../utils/printReceipt";
import { createPayment } from "../../services/api";
import { todayKey } from "../../utils/dates";

// Only fills gaps in a real sale. There used to be a sample bill here ("Signature
// Cocktail", LKR 715, "Kandy Branch"): opening this page with no sale — a reload
// clears it — showed that bill, and Pay tried to record a payment against it.
// With no sale the page now goes back to the till (below).
const defaultState = {
  cashierName: "Cashier",
  branchName: "",
  branchLabel: "",
  paymentMethod: "Cash",
  items: [],
  subtotal: 0,
  discount: 0,
  tax: 0,
  total: 0,
};

const InvoicePreview = () => {
  const navigate = useNavigate();
  const location = useLocation();

  const invoice = useMemo(() => ({
    ...defaultState,
    ...(location.state || {}),
  }), [location.state]);
  
  const [isPaid, setIsPaid] = useState(false);
  const [printed, setPrinted] = useState(false);
  const [payError, setPayError] = useState("");

  // Paid and printed: back to the till, ready for the next customer. It used to
  // wait a flat five seconds whatever happened, which is a long time to stand
  // at a counter with the next person waiting. If the bill did not print, the
  // longer pause stays so the cashier can press Print Bill.
  useEffect(() => {
    if (!isPaid) return undefined;
    const timer = setTimeout(() => navigate("/cashier/pos"), printed ? 0 : 3000);
    return () => clearTimeout(timer);
  }, [isPaid, printed, navigate]);

  // No sale to show (opened directly, or reloaded): back to the till.
  if (!location.state?.orderId) return <Navigate to="/cashier/pos" replace />;

  const grandTotal = Number(invoice.total ?? 0).toFixed(2);
  const subtotalNum = Number(invoice.subtotal ?? 0);
  const subtotal = subtotalNum.toFixed(2);
  const discountPct = Number(invoice.discount ?? 0);
  const discountAmount = (subtotalNum * discountPct / 100).toFixed(2);
  const serviceFee = Number(invoice.serviceFee ?? 0).toFixed(2);
  const tax = Number(invoice.tax ?? 0).toFixed(2);
  const deliveryCharge = Number(invoice.deliveryCharge ?? 0).toFixed(2);
  const packingCharge = Number(invoice.packingCharge ?? 0).toFixed(2);

  const handlePrint = () => {
    printReceipt(invoice);
    setPrinted(true);
  };

  // A credit bill is handed over unpaid: print it, record no payment. The money
  // is recorded on Credit Sales when the customer pays. A complimentary bill the
  // same way: nothing is collected, so no payment is recorded.
  const handleCreditBill = () => {
    try {
      printReceipt(invoice);
      setPrinted(true);
    } catch {
      setPayError("The bill did not print. Use Print Bill.");
    }
    setIsPaid(true);
  };

  const handlePay = async () => {
    setPayError("");
    try {
      const numericOrderId = Number(invoice.orderId);
      const rawMethod = (invoice.paymentMethod || "cash").toLowerCase().replace(/\s+/g, "_");
      const validMethods = ["cash", "card", "mobile_pay", "voucher", "split", "bank_transfer"];
      await createPayment({
        pay_method: validMethods.includes(rawMethod) ? rawMethod : "cash",
        pay_status: "paid",
        pay_date: todayKey(),
        pay_amount: Number(grandTotal),
        or_id: Number.isFinite(numericOrderId) ? numericOrderId : null,
      });
      setIsPaid(true);
      // The bill prints itself the moment the payment is recorded. A sale the
      // customer has paid for and holds no receipt for is the one thing a till
      // must not do, and nobody should have to remember a second button for it.
      try {
        printReceipt(invoice);
        setPrinted(true);
      } catch {
        setPayError("The payment went through, but the bill did not print. Use Print Bill.");
      }
    } catch (err) {
      const d = err?.response?.data;
      setPayError(d?.error || d?.errors?.[0]?.message || d?.message || err?.message || "Payment recording failed");
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_top_left,rgba(14,165,233,0.18),transparent_35%),radial-gradient(circle_at_top_right,rgba(34,197,94,0.16),transparent_32%),linear-gradient(135deg,#eff6ff_0%,#f8fafc_45%,#edfdf3_100%)] px-3 py-3 text-slate-900 sm:px-4 sm:py-4">
      <div className="pointer-events-none absolute -left-22.5 -top-22.5 h-56 w-56 rounded-full bg-sky-300/25 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-25 -right-17.5 h-64 w-64 rounded-full bg-emerald-300/20 blur-3xl" />
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgba(148,163,184,0.07)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,0.07)_1px,transparent_1px)] bg-size-[36px_36px] opacity-30" />

      <div className="relative z-10 mx-auto w-full max-w-xl rounded-3xl bg-white shadow-[0_14px_40px_rgba(15,23,42,0.16)] ring-1 ring-slate-200/70">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-3 py-3 sm:px-4">
          <h1 className="text-lg font-semibold text-slate-900 sm:text-xl">Invoice Preview</h1>

          <div className="flex items-center gap-2">
            {/* Paying prints the bill, so there is no button for it in the
                ordinary run of things. One appears only if that print did not
                happen — a jammed printer should not cost the customer a
                receipt. */}
            {isPaid && !printed && (
              <button
                onClick={handlePrint}
                className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-[#0A5BAE] to-[#19A4E5] px-3 py-2 text-xs font-semibold text-white shadow-md shadow-sky-200 transition hover:-translate-y-px sm:text-sm"
              >
                <FaPrint className="h-3.5 w-3.5" />
                Print Bill
              </button>
            )}

            <button
              onClick={() => navigate("/cashier/pos")}
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-500 transition hover:bg-slate-200"
            >
              <FaTimes className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="space-y-3 px-3 py-3 sm:px-4 sm:py-4">
          <section className="rounded-2xl bg-linear-to-r from-[#0A5BAE] via-[#11A9DF] to-[#55C24A] px-4 py-3 text-white shadow-[0_12px_24px_rgba(16,185,129,0.12)]">
            <div className="flex flex-col gap-2.5 md:flex-row md:items-start md:justify-between">
              <div>
                <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">Hotel POS</h2>
                <p className="mt-1 text-[11px] text-white/80 sm:text-xs">Point of Sale System</p>
                <p className="mt-1 whitespace-pre-line text-[11px] text-white/80 sm:text-xs">{invoice.branchLabel}</p>
              </div>

              <div className="grid gap-2 sm:grid-cols-2 md:min-w-52">
                <div className="rounded-2xl bg-white/15 px-3 py-2.5 text-right backdrop-blur-sm">
                  <div className="text-[9px] uppercase tracking-[0.18em] text-white/80">Invoice No.</div>
                  <div className="mt-1 text-base font-semibold sm:text-lg">{invoice.orderId}</div>
                </div>
                <div className="rounded-2xl bg-white/15 px-3 py-2.5 text-right backdrop-blur-sm">
                  <div className="text-[9px] uppercase tracking-[0.18em] text-white/80">Cashier</div>
                  <div className="mt-1 text-sm font-semibold sm:text-base">{invoice.cashierName}</div>
                </div>
              </div>
            </div>
          </section>

          <div className="grid gap-2.5 md:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 shadow-sm">
              <div className="text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-500">Cashier Details</div>
              <div className="mt-2 text-sm font-semibold text-slate-900 sm:text-base">{invoice.cashierName}</div>
              <div className="mt-0.5 text-[11px] text-slate-500">Cashier</div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 shadow-sm">
              <div className="text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-500">Customer</div>
              <div className="mt-2 text-sm font-semibold text-slate-900 sm:text-base">Walk-in Customer</div>
              <div className="mt-0.5 text-[11px] text-slate-500">Counter Sale</div>
            </div>
          </div>

          <section className="overflow-hidden rounded-2xl border border-slate-200 shadow-sm">
            <div className="overflow-x-auto">
              <table className="min-w-full border-collapse text-left text-[11px] sm:text-sm">
                <thead>
                  <tr className="bg-linear-to-r from-[#0A5BAE] to-[#19A4E5] text-white">
                    <th className="px-3 py-2.5 font-semibold uppercase tracking-widest">Item</th>
                    <th className="px-3 py-2.5 font-semibold uppercase tracking-widest">Code</th>
                    <th className="px-3 py-2.5 font-semibold uppercase tracking-widest">Price</th>
                    <th className="px-3 py-2.5 font-semibold uppercase tracking-widest">Qty</th>
                    <th className="px-3 py-2.5 font-semibold uppercase tracking-widest text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {invoice.items.map((item) => (
                    <tr key={item.Bpro_id} className="align-middle">
                      <td className="px-3 py-2.5 font-semibold text-slate-900">
                        {item.pro_name}
                        {item.discountPct > 0 && (
                          <span className="ml-1.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700">-{item.discountPct}%</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-500">{item.Bpro_id > 0 ? item.Bpro_id : "Outside"}</td>
                      <td className="px-3 py-2.5 text-slate-900">
                        LKR {Number(item.unitPrice).toFixed(2)}
                        {item.originalPrice && (
                          <span className="ml-1 text-[10px] text-slate-400 line-through">LKR {Number(item.originalPrice).toFixed(2)}</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-900">{item.qty}</td>
                      <td className="px-3 py-2.5 text-right font-semibold text-slate-900">LKR {Number(item.total).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-slate-50 px-3 py-3 shadow-sm">
            <div className="space-y-1.5 text-xs text-slate-600 sm:text-sm">
              <div className="flex items-center justify-between">
                <span>Subtotal</span>
                <span className="font-semibold text-slate-900">LKR {subtotal}</span>
              </div>
              {discountPct > 0 && (
                <div className="flex items-center justify-between">
                  <span>Discount ({discountPct}%)</span>
                  <span className="font-semibold text-emerald-600">- LKR {discountAmount}</span>
                </div>
              )}
              {Number(serviceFee) > 0 && (
                <div className="flex items-center justify-between">
                  <span>Service Charge</span>
                  <span className="font-semibold text-slate-900">LKR {serviceFee}</span>
                </div>
              )}
              {Number(tax) > 0 && (
                <div className="flex items-center justify-between">
                  <span>Tax</span>
                  <span className="font-semibold text-slate-900">LKR {tax}</span>
                </div>
              )}
              {Number(packingCharge) > 0 && (
                <div className="flex items-center justify-between">
                  <span>Packing Charge</span>
                  <span className="font-semibold text-slate-900">LKR {packingCharge}</span>
                </div>
              )}
              {Number(deliveryCharge) > 0 && (
                <div className="flex items-center justify-between">
                  <span>Delivery Charge</span>
                  <span className="font-semibold text-slate-900">LKR {deliveryCharge}</span>
                </div>
              )}
              <div className="flex items-center justify-between border-t border-slate-200 pt-2.5 text-sm font-semibold text-slate-900">
                <span>Grand Total</span>
                <span className="text-xl tracking-tight sm:text-2xl">LKR {grandTotal}</span>
              </div>
              {invoice.complimentary && (
                <>
                  <div className="flex items-center justify-between">
                    <span>Complimentary</span>
                    <span className="font-semibold text-violet-600">- LKR {grandTotal}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm font-semibold text-slate-900">
                    <span>To pay</span>
                    <span>LKR 0.00</span>
                  </div>
                </>
              )}
            </div>
          </section>

          <section className="flex flex-col gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-500">Payment Method</div>
              {invoice.complimentary ? (
                <>
                  <div className="mt-1 text-sm font-semibold text-violet-600 sm:text-base">Complimentary — free of charge</div>
                  <div className="mt-0.5 text-xs text-slate-600">{invoice.complimentary.reason}</div>
                </>
              ) : invoice.credit ? (
                <>
                  <div className="mt-1 text-sm font-semibold text-amber-600 sm:text-base">Credit — to be paid later</div>
                  <div className="mt-0.5 text-xs text-slate-600">
                    {invoice.credit.customer}{invoice.credit.phone ? ` · ${invoice.credit.phone}` : ""}
                  </div>
                </>
              ) : (
                <div className="mt-1 text-sm font-semibold text-emerald-600 sm:text-base">{invoice.paymentMethod} Payment</div>
              )}
              {printed && (
                <div className="mt-0.5 text-[11px] text-slate-500">Bill sent to the printer</div>
              )}
            </div>
            <button
              type="button"
              onClick={invoice.credit || invoice.complimentary ? handleCreditBill : handlePay}
              disabled={isPaid}
              className="inline-flex items-center justify-center rounded-xl bg-[#55C24A] px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#49b03f] disabled:cursor-default disabled:opacity-70 sm:text-sm"
            >
              {invoice.complimentary
                ? (isPaid ? "DONE" : "PRINT COMPLIMENTARY BILL")
                : invoice.credit ? (isPaid ? "DONE" : "PRINT CREDIT BILL") : isPaid ? "PAID" : "PAY NOW"}
            </button>
          </section>

          {payError && (
            <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-600 border border-red-200">
              {payError}
            </div>
          )}
          <div className="border-t border-slate-200 pt-2 text-center text-[11px] text-slate-500">
            <p>Thank you for your purchase!</p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default InvoicePreview;
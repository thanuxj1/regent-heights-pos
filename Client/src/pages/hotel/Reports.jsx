import React, { useEffect, useMemo, useState } from "react";
import AppShell from "../../components/AppShell";
import { useAuth } from "../../context/AuthContext";
import { getReportSummary, getReportTransactions, getReportProducts, getReportPurchases, getReportPayables, getReportOrdersMix, getReportSalesSummary, getBranchById } from "../../services/api";
import { card, input, label, btn, th, td, errorBox, money, dmy, ymd, addDays, today } from "./ui";
import { DOCUMENT_LOGO, hideIfMissing } from "../../brand";
import { dayKey } from "../../utils/dates";
import { exportCsv as downloadCsv, dateCell } from "../../utils/exportCsv";
import { downloadProfitReportPdf } from "../../utils/profitReportPdf";
import { downloadSalesSummaryCsv, downloadSalesSummaryPdf, salesSummaryTitle } from "../../utils/salesSummaryReport";

const PRESETS = [
  ["Today",        () => [today(), today()]],
  ["Yesterday",    () => { const y = ymd(addDays(new Date(), -1)); return [y, y]; }],
  ["Last 7 days",  () => [ymd(addDays(new Date(), -6)), today()]],
  ["Last 30 days", () => [ymd(addDays(new Date(), -29)), today()]],
  ["This month",   () => [ymd(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), today()]],
  ["This year",    () => [`${new Date().getFullYear()}-01-01`, today()]],
];

// The sales sheet's own style: plain figures, the currency said once above.
const amount = (v) => Number(v || 0).toLocaleString("en-LK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const CAT_LABEL = {
  supplier_payments: "Paid to suppliers",
  utilities: "Utilities", salary: "Salary", raw_materials: "Raw Materials",
  commission: "Commission", maintenance: "Maintenance", marketing: "Marketing",
  delivery: "Delivery", food_packets: "Food Packets", other: "Other",
  waste: "Wasted raw materials",
  outside_items: "Outside items bought",
};

export default function Reports() {
  const { user } = useAuth();
  const branchId = user?.b_id ?? user?.B_id ?? null;

  const [from, setFrom] = useState(ymd(addDays(new Date(), -29)));
  const [to, setTo] = useState(today());
  const [preset, setPreset] = useState("Last 30 days");
  const [data, setData] = useState(null);
  const [ledger, setLedger] = useState(null);
  const [prodReport, setProdReport] = useState(null);
  const [payables, setPayables] = useState(null);
  const [mix, setMix] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [prodSort, setProdSort] = useState("sales");
  const [tab, setTab] = useState("overview");
  const [kind, setKind] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = async () => {
    if (!branchId) return;
    setLoading(true); setError("");
    try {
      const [s, t, p, pay, mx, sh] = await Promise.all([
        getReportSummary({ b_id: branchId, from, to }),
        getReportTransactions({ b_id: branchId, from, to, kind }),
        getReportProducts({ b_id: branchId, from, to }),
        getReportPayables({ b_id: branchId }),
        getReportOrdersMix({ b_id: branchId, from, to }),
        getReportSalesSummary({ b_id: branchId, from, to }),
      ]);
      setData(s); setLedger(t); setProdReport(p); setPayables(pay); setMix(mx); setSheet(sh);
    } catch (e) {
      setError(e?.response?.data?.message || "Could not load reports");
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [branchId, from, to, kind]);

  const applyPreset = (name, fn) => { const [f, t] = fn(); setPreset(name); setFrom(f); setTo(t); };

  const exportCsv = () => {
    if (!ledger?.transactions?.length) return;
    const head = ["Date", "Time", "Type", "Direction", "Amount", "Delivery charge", "Method", "Reference", "Party", "Handled by"];
    const clock = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? "" : d.toTimeString().slice(0, 5); };
    const rows = ledger.transactions.map(t => [
      dateCell(dayKey(t.at)), clock(t.at), t.type, t.direction,
      t.amount, t.delivery_charge > 0 ? t.delivery_charge : "", t.method || "", t.reference || "", t.party || "", t.handled_by || "",
    ]);
    downloadCsv(`report_${from}_to_${to}`, head, rows);
  };

  const sortedProducts = useMemo(() => {
    const list = [...(prodReport?.products ?? [])];
    // Lowest margin first for "margin" (the dishes to look at); everything else biggest first.
    return prodSort === "name" ? list.sort((a, b) => a.name.localeCompare(b.name))
      : prodSort === "margin" ? list.sort((a, b) => a.margin_pct - b.margin_pct)
      : list.sort((a, b) => b[prodSort] - a[prodSort]);
  }, [prodReport, prodSort]);

  const exportProductsCsv = () => {
    if (!prodReport?.products?.length) return;
    const head = ["Product", "Category", "Units sold", "Sales", "Cost", "Profit", "Margin %", "Cost price set?"];
    const rows = sortedProducts.map(p => [p.name, p.category || "", p.units, p.sales, p.cost, p.profit, p.margin_pct, p.no_cost_set ? "NO" : "yes"]);
    downloadCsv(`product_profit_${from}_to_${to}`, head, rows);
  };

  // The four reports the owners ask for, each its own file. They are built from the
  // full ledger for the range, whatever the Transactions tab is currently filtered to.
  const fullLedger = async () => (await getReportTransactions({ b_id: branchId, from, to, kind: "all" })).transactions ?? [];
  const clockOf = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? "" : d.toTimeString().slice(0, 5); };
  const methodOf = (m) => (m && m !== "—" ? String(m).replace(/_/g, " ") : "");
  const subtotals = (rows, keyFn) => {
    const by = {};
    rows.forEach(r => { const k = keyFn(r) || "unspecified"; by[k] = (by[k] || 0) + r.signed; });
    return Object.entries(by).sort((a, b) => b[1] - a[1]);
  };

  const exportRevenueCsv = async () => {
    const all = (await fullLedger()).filter(t => /^(Hotel payment|Restaurant|Delivery COD|Credit payment)/.test(t.type))
      .map(t => ({ ...t, signed: t.direction === "out" ? -t.amount : t.amount }));
    const head = ["Date", "Time", "Source", "Amount (refunds negative)", "Delivery charge", "Payment method", "Reference", "Customer / guest", "Handled by"];
    const rows = all.map(t => [dateCell(dayKey(t.at)), clockOf(t.at), t.type, t.signed,
      t.delivery_charge > 0 ? t.delivery_charge : "", methodOf(t.method), t.reference || "", t.party || "", t.handled_by || ""]);
    rows.push([], ["TOTAL REVENUE", "", "", all.reduce((s, t) => s + t.signed, 0)]);
    rows.push([], ["BY SOURCE"], ...subtotals(all, t => t.type.replace(/\s*\(.*\)/, "")).map(([k, v]) => [k, "", "", v]));
    rows.push([], ["BY PAYMENT METHOD"], ...subtotals(all, t => methodOf(t.method)).map(([k, v]) => [k, "", "", v]));
    downloadCsv(`revenue_${from}_to_${to}`, head, rows);
  };

  const exportExpensesCsv = async () => {
    const all = (await fullLedger()).filter(t => /^(Expense|Commission|Waste)/.test(t.type))
      .map(t => ({ ...t, signed: t.amount }));
    const head = ["Date", "Time", "Type", "Amount", "Description / party", "Reference", "Recorded by"];
    const rows = all.map(t => [dateCell(dayKey(t.at)), clockOf(t.at), t.type, t.amount, t.party || "", t.reference || "", t.handled_by || ""]);
    rows.push([], ["TOTAL EXPENSES", "", "", all.reduce((s, t) => s + t.amount, 0)]);
    rows.push([], ["BY TYPE"], ...subtotals(all, t => t.type).map(([k, v]) => [k, "", "", v]));
    rows.push([], ["Supplier purchases are in the Purchasing report."]);
    downloadCsv(`expenses_${from}_to_${to}`, head, rows);
  };

  const exportPurchasingCsv = async () => {
    const p = await getReportPurchases({ b_id: branchId, from, to });
    const head = ["PO #", "Order date", "Supplier", "Status", "Item", "Qty", "Unit price", "Line total", "PO total", "Paid", "Still owed"];
    const first = new Set();
    const rows = (p.lines ?? []).map(l => {
      const o = (p.orders ?? []).find(x => x.po_id === l.po_id);
      const isFirst = !first.has(l.po_id); first.add(l.po_id);
      return [l.po_id, dateCell(dayKey(l.order_date)), l.supplier, l.status, l.item, l.qty, l.unit_price, l.line_total,
        isFirst ? o?.total : "", isFirst ? o?.paid : "", isFirst ? o?.balance : ""];
    });
    const t = p.totals ?? {};
    rows.push([], ["TOTAL PURCHASED", "", "", "", "", "", "", "", t.purchased], ["TOTAL PAID", "", "", "", "", "", "", "", t.paid], ["STILL OWED TO SUPPLIERS", "", "", "", "", "", "", "", t.owed]);
    downloadCsv(`purchasing_${from}_to_${to}`, head, rows);
  };

  const TYPE_LABEL = { "dine-in": "Dine-in", takeaway: "Takeaway", delivery: "Delivery", unknown: "Not recorded" };
  const exportOrdersCsv = () => {
    if (!mix) return;
    const head = ["Section", "Item", "Orders", "Order value (LKR)", "Share of orders", "Delivery charges", "Cash on delivery still with rider", "Cash on delivery handed over"];
    const rows = [
      ...mix.types.map(t => ["Order types", TYPE_LABEL[t.type] || t.type, t.orders, t.value, `${t.orders_pct}%`, "", "", ""]),
      ["Order types", "TOTAL", mix.totals.orders, mix.totals.value, "100%", "", "", ""],
      [],
      ...mix.delivery.by_partner.map(p => ["Deliveries by partner", p.partner, p.orders, p.value, "", p.delivery_charges, p.cod_outstanding, p.cod_settled]),
      ["Deliveries by partner", "TOTAL", mix.delivery.orders, mix.delivery.value, "", mix.delivery.delivery_charges, mix.delivery.cod_outstanding, mix.delivery.cod_settled],
      [],
      ...mix.delivery.by_payment.map(m => ["Deliveries by how paid", String(m.method).replace(/_/g, " "), m.orders, m.value, "", "", "", ""]),
    ];
    downloadCsv(`orders_and_deliveries_${from}_to_${to}`, head, rows);
  };

  const exportPayablesCsv = () => {
    if (!payables) return;
    const head = ["Owed to", "Kind", "Reference", "Received / earned", "Amount owed", "Days outstanding", "Contact"];
    const rows = [];
    payables.suppliers.forEach(s => {
      s.orders.forEach(o => rows.push([s.supplier, "Supplier", `PO#${o.po_id}`, dateCell(dayKey(o.received_date)), o.balance, o.days_outstanding ?? "", s.contact || ""]));
      rows.push([`${s.supplier} — subtotal`, "", "", "", s.owed]);
    });
    payables.commissions.forEach(c => rows.push([c.agent, "Agent commission", `${c.records} record(s)`, dateCell(dayKey(c.oldest)), c.owed, "", ""]));
    rows.push([], ["OWED TO SUPPLIERS", "", "", "", payables.totals.suppliers], ["OWED TO AGENTS (commission)", "", "", "", payables.totals.commissions], ["TOTAL WE OWE", "", "", "", payables.totals.total]);
    downloadCsv(`who_we_owe_${payables.as_of}`, head, rows);
  };

  // The statement an auditor can read cold: every line explained, notes at the end.
  const propertyNameOf = async () => {
    try {
      const b = await getBranchById(branchId);
      return b?.B_name ?? b?.data?.B_name ?? "";
    } catch { return ""; }
  };
  const exportSalesSummaryPdf = async () => {
    if (sheet) downloadSalesSummaryPdf(sheet, from, to, await propertyNameOf());
  };

  const exportProfitPdf = async () => {
    if (!data) return;
    let propertyName = "";
    try {
      const b = await getBranchById(branchId);
      propertyName = b?.B_name ?? b?.data?.B_name ?? "";
    } catch { /* the statement is still valid without a name on it */ }
    const preparedBy = [user?.u_fname, user?.u_lname].filter(Boolean).join(" ") || user?.u_email || "";
    downloadProfitReportPdf({ data, payables, from, to, propertyName, preparedBy });
  };

  const exportSummaryCsv = () => {
    if (!data) return;
    const d = data.by_department;
    const pct = (v) => `${v}%`;
    const head = ["Item", "Amount (LKR)", "Note"];
    const line = (label, value, note = "") => [label, value, note];
    const title = (t) => [t.toUpperCase(), "", ""];
    const totalCosts = data.expenses.total + data.expenses.commissions;
    const rows = [
      line("Profit report", `${from} to ${to}`, `${data.range.days} day(s)`),
      [],
      title("Summary"),
      line("Total revenue", money(data.revenue.total), "Hotel + restaurant"),
      ...(data.imported?.total > 0 ? [
        line("  of which from the old sales reports", money(data.imported.total), `${data.imported.days} day(s) before the system went live, typed in from the daily summary sheets`),
        ...data.imported.by_line.map(l => line(`    ${l.department === "hotel" ? "Hotel" : "Restaurant"}: ${l.line}`, money(l.total))),
      ] : []),
      line("Total costs", money(totalCosts), "Everything paid out"),
      line("NET PROFIT", money(data.profit.net), `Revenue minus costs — ${pct(data.profit.margin_pct)} of revenue`),
      [],
      title("Hotel"),
      line("Revenue", money(d.hotel.revenue), "Rooms, meals and room service charged to guests"),
      line("  Agent commissions", money(d.hotel.costs.commissions)),
      line("  Hotel supplies bought", money(d.hotel.costs.supplies_bought), "Cleaning products and other consumables, as paid"),
      line("  Hotel supplies wasted", money(d.hotel.costs.supplies_wasted)),
      ...(d.hotel.costs.outside_items > 0 ? [line("  Outside items bought", money(d.hotel.costs.outside_items), "Bought elsewhere for guests and put on their bill")] : []),
      line("Hotel costs", money(d.hotel.cost_total)),
      line("HOTEL PROFIT (before whole-property costs)", money(d.hotel.profit)),
      [],
      title("Restaurant"),
      line("Revenue", money(d.restaurant.revenue), `${d.restaurant.orders} orders`),
      line("  of which paid at the till or by card", money(d.restaurant.paid_at_till ?? 0)),
      line("  of which cash on delivery received", money(d.restaurant.cod_received ?? 0), `${d.restaurant.cod_orders ?? 0} delivery order(s) — counted on the day the rider handed the cash over`),
      line("  of which credit sales paid", money(d.restaurant.credit_received ?? 0), `${d.restaurant.credit_orders ?? 0} bill(s) — counted on the day the customer paid`),
      line("  of which delivery charges", money(d.restaurant.delivery_charges ?? 0), "Already included in revenue"),
      line("  of which packing charges", money(d.restaurant.packing_charges ?? 0), "Takeaway and delivery — already included in revenue"),
      line("  less refunds handed back", money(-(d.restaurant.refunds ?? 0)), `${d.restaurant.refund_count ?? 0} refund(s) — already taken off revenue, on the day each was given`),
      line("Complimentary / free of charge (not in revenue)", money(d.restaurant.complimentary?.value ?? 0), `${d.restaurant.complimentary?.orders ?? 0} order(s) given away — value at menu prices, nothing collected`),
      line("  Food and drink bought", money(d.restaurant.costs.food_and_drink_bought), "Ingredients and resale products, as paid to suppliers"),
      line("  Food wasted", money(d.restaurant.costs.food_wasted)),
      line("  Raw materials, packaging, delivery costs", money(d.restaurant.costs.raw_materials_packaging_delivery), "Recorded expenses"),
      ...(d.restaurant.costs.outside_items > 0 ? [line("  Outside items bought", money(d.restaurant.costs.outside_items), "Bought elsewhere and sold on at the till")] : []),
      line("Restaurant costs", money(d.restaurant.cost_total)),
      line("RESTAURANT PROFIT (before whole-property costs)", money(d.restaurant.profit)),
      line("Dish profit (food sold vs what it cost to make)", money(data.product_profit?.profit ?? 0), `${pct(data.product_profit?.margin_pct ?? 0)} margin — see Product Profit`),
      [],
      title("Costs for the whole property (not divided between hotel and restaurant)"),
      ...d.shared.by_category.map(c => line(`  ${CAT_LABEL[c.exp_category] || c.exp_category}`, money(c.total))),
      line("Total costs for the whole property", money(d.shared.total), d.shared.total > 0 ? "Utilities, salaries, maintenance etc. They serve both sides, so they are shown once" : "None recorded in this period"),
      [],
      title("How it adds up"),
      line("Hotel profit", money(d.hotel.profit)),
      line("Restaurant profit", money(d.restaurant.profit)),
      line("Less: costs for the whole property", money(-d.shared.total)),
      line("NET PROFIT", money(data.profit.net), `${pct(data.profit.margin_pct)} of revenue`),
    ];
    downloadCsv(`profit_report_${from}_to_${to}`, head, rows);
  };

  const maxDay = useMemo(() => {
    if (!data?.daily?.length) return 0;
    return Math.max(...data.daily.map(d => Math.max(d.revenue, d.expenses)));
  }, [data]);

  const tabStyle = (t) => ({
    padding: "10px 20px", border: "none", background: "none", cursor: "pointer", fontSize: 14,
    fontWeight: tab === t ? 700 : 400, color: tab === t ? "#1565C0" : "#64748B",
    borderBottom: tab === t ? "2px solid #1565C0" : "2px solid transparent",
  });

  return (
    <AppShell title="Reports">
      <img src={DOCUMENT_LOGO} alt="" onError={hideIfMissing}
        style={{ maxHeight: 56, maxWidth: 220, objectFit: "contain", marginBottom: 16, display: "block" }} />
      {error && <div style={errorBox}>{error}</div>}

      {/* Range controls */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 20 }}>
        {PRESETS.map(([name, fn]) => (
          <button key={name} onClick={() => applyPreset(name, fn)}
            style={{
              padding: "7px 14px", borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: "pointer",
              border: preset === name ? "1px solid #1565C0" : "1px solid #E2E8F0",
              background: preset === name ? "#1565C0" : "#fff",
              color: preset === name ? "#fff" : "#64748B",
            }}>{name}</button>
        ))}
        <div style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: 6 }}>
          <input type="date" value={from} onChange={e => { setFrom(e.target.value); setPreset("Custom"); }}
            style={{ ...input, width: 150 }} />
          <span style={{ color: "#94A3B8" }}>→</span>
          <input type="date" value={to} onChange={e => { setTo(e.target.value); setPreset("Custom"); }}
            style={{ ...input, width: 150 }} />
        </div>
        <div style={{ flex: 1 }} />
        <button onClick={exportRevenueCsv} disabled={!data} style={btn("ghost")}>Revenue report</button>
        <button onClick={exportExpensesCsv} disabled={!data} style={btn("ghost")}>Expenses report</button>
        <button onClick={exportPurchasingCsv} disabled={!data} style={btn("ghost")}>Purchasing report</button>
        <button onClick={exportOrdersCsv} disabled={!mix} style={btn("ghost")}>Orders & deliveries</button>
        <button onClick={exportPayablesCsv} disabled={!payables} style={btn("ghost")}>Who we owe</button>
        <button onClick={exportSalesSummaryPdf} disabled={!sheet} style={btn("ghost")}>Sales summary (PDF)</button>
        <button onClick={() => downloadSalesSummaryCsv(sheet, from, to)} disabled={!sheet} style={btn("ghost")}>Sales summary (Excel)</button>
        <button onClick={exportProfitPdf} disabled={!data} style={btn("ghost")}>Profit report (PDF)</button>
        <button onClick={exportSummaryCsv} disabled={!data} style={btn("ghost")}>Profit report (Excel)</button>
        <button onClick={exportCsv} disabled={!ledger?.transactions?.length} style={btn("ghost")}>All transactions</button>
      </div>

      {loading ? (
        <div style={{ textAlign: "center", padding: 60, color: "#94A3B8" }}>Loading reports…</div>
      ) : !data ? null : (
        <>
          {/* Headline numbers */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 14, marginBottom: 22 }}>
            {[
              ["Total Revenue", money(data.revenue.total), "#065F46", "#D1FAE5", `${data.range.days} day(s)`],
              ["Expenses", money(data.expenses.total + data.expenses.commissions), "#B91C1C", "#FEE2E2",
                `incl. ${money(data.expenses.commissions)} commission`],
              ["Net Profit", money(data.profit.net),
                data.profit.net >= 0 ? "#1565C0" : "#B91C1C", "#EFF6FF", `${data.profit.margin_pct}% margin`],
              ["Dish Profit", money(data.product_profit?.profit ?? 0), "#92400E", "#FEF3C7",
                `${data.product_profit?.margin_pct ?? 0}% margin on food sold`],
              ["Hotel Profit", money(data.by_department?.hotel.profit ?? 0),
                (data.by_department?.hotel.profit ?? 0) >= 0 ? "#6B21A8" : "#B91C1C", "#F3E8FF",
                `revenue ${money(data.by_department?.hotel.revenue ?? 0)} · before whole-property costs`],
              ["Restaurant Profit", money(data.by_department?.restaurant.profit ?? 0),
                (data.by_department?.restaurant.profit ?? 0) >= 0 ? "#9A3412" : "#B91C1C", "#FFEDD5",
                `revenue ${money(data.by_department?.restaurant.revenue ?? 0)} · before whole-property costs`],
            ].map(([k, v, fg, bg, sub]) => (
              <div key={k} style={{ background: bg, borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: "#64748B", textTransform: "uppercase", letterSpacing: 1 }}>{k}</div>
                <div style={{ fontSize: 22, fontWeight: 700, color: fg, margin: "5px 0 2px" }}>{v}</div>
                <div style={{ fontSize: 11, color: "#94A3B8" }}>{sub}</div>
              </div>
            ))}
          </div>

          <div style={{ ...card, overflow: "hidden" }}>
            <div style={{ display: "flex", borderBottom: "1px solid #E2E8F0", paddingLeft: 8 }}>
              <button onClick={() => setTab("overview")} style={tabStyle("overview")}>Overview</button>
              <button onClick={() => setTab("daily")}    style={tabStyle("daily")}>Daily Breakdown</button>
              <button onClick={() => setTab("sheet")}    style={tabStyle("sheet")}>Sales Summary</button>
              <button onClick={() => setTab("orders")}   style={tabStyle("orders")}>Orders &amp; Deliveries</button>
              <button onClick={() => setTab("products")} style={tabStyle("products")}>Product Profit</button>
              <button onClick={() => setTab("owed")}     style={tabStyle("owed")}>Who We Owe</button>
              <button onClick={() => setTab("ledger")}   style={tabStyle("ledger")}>Transactions</button>
            </div>

            {/* Overview */}
            {tab === "overview" && (
              <div style={{ padding: 24, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 30 }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14, color: "#1E293B", marginBottom: 14 }}>Revenue Split</div>
                  {[
                    ["Hotel (rooms, meals, room service)", data.revenue.hotel, "#1565C0"],
                    ["Restaurant (walk-in)", data.revenue.restaurant, "#F59E0B"],
                  ].map(([k, v, c]) => {
                    const pct = data.revenue.total ? (v / data.revenue.total) * 100 : 0;
                    return (
                      <div key={k} style={{ marginBottom: 14 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 4 }}>
                          <span style={{ color: "#475569" }}>{k}</span>
                          <span style={{ fontWeight: 700, color: "#1E293B" }}>
                            {money(v)} <span style={{ color: "#94A3B8", fontSize: 11 }}>({pct.toFixed(1)}%)</span>
                          </span>
                        </div>
                        <div style={{ background: "#F1F5F9", borderRadius: 4, height: 9 }}>
                          <div style={{ width: `${pct}%`, height: "100%", background: c, borderRadius: 4 }} />
                        </div>
                      </div>
                    );
                  })}
                  {/* Part of the Restaurant figure above, not on top of it — the bars
                      still add up to the total. Shown so delivery income is visible. */}
                  <div style={{ fontSize: 12, color: "#64748B", marginTop: -4, lineHeight: 1.7 }}>
                    Restaurant includes:<br />
                    · paid at the till or by card{" "}
                    <strong style={{ color: "#1E293B" }}>{money(data.by_department?.restaurant.paid_at_till ?? 0)}</strong><br />
                    · cash on delivery handed over by riders{" "}
                    <strong style={{ color: "#1E293B" }}>{money(data.by_department?.restaurant.cod_received ?? 0)}</strong>
                    {" "}({data.by_department?.restaurant.cod_orders ?? 0} order(s))<br />
                    · credit sales paid{" "}
                    <strong style={{ color: "#1E293B" }}>{money(data.by_department?.restaurant.credit_received ?? 0)}</strong>
                    {" "}({data.by_department?.restaurant.credit_orders ?? 0} bill(s))<br />
                    · delivery charges of{" "}
                    <strong style={{ color: "#1E293B" }}>{money(data.revenue.delivery_charges ?? 0)}</strong>
                    {data.by_department?.restaurant.refunds > 0 && (
                      <><br />· less refunds handed back{" "}
                        <strong style={{ color: "#B91C1C" }}>−{money(data.by_department.restaurant.refunds)}</strong>
                        {" "}({data.by_department.restaurant.refund_count} refund(s))</>
                    )}
                    {data.by_department?.restaurant.complimentary?.orders > 0 && (
                      <><br /><span style={{ color: "#7C3AED" }}>
                        Not in revenue: complimentary / free of charge{" "}
                        <strong>{money(data.by_department.restaurant.complimentary.value)}</strong>
                        {" "}({data.by_department.restaurant.complimentary.orders} order(s) given away)
                      </span></>
                    )}
                    {payables && data.receivables?.cod_outstanding > 0 && (
                      <><br /><span style={{ color: "#B45309" }}>
                        Not counted yet: {money(data.receivables.cod_outstanding)} of cash on delivery still with riders.
                      </span></>
                    )}
                    {data.receivables?.credit_outstanding > 0 && (
                      <><br /><span style={{ color: "#B45309" }}>
                        Not counted yet: {money(data.receivables.credit_outstanding)} of credit sales still unpaid
                        ({data.receivables.credit_outstanding_orders} bill(s)) — see Credit Sales.
                      </span></>
                    )}
                  </div>

                  {/* Days from before go-live: inside the bars above, shown line by
                      line as the old summary sheets named them. */}
                  {data.imported?.total > 0 && (
                    <div style={{ marginTop: 18, background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 10, padding: 14 }}>
                      <div style={{ fontWeight: 700, fontSize: 13, color: "#92400E", marginBottom: 4 }}>
                        From the old sales reports: {money(data.imported.total)}
                      </div>
                      <div style={{ fontSize: 11, color: "#A16207", marginBottom: 8 }}>
                        {data.imported.days} day(s) before the system went live, typed in from the daily summary sheets.
                        Already included in the figures above; daily totals only, with no orders or guests behind them.
                      </div>
                      {[["hotel", "Hotel"], ["restaurant", "Restaurant"]].map(([dep, label]) => {
                        const lines = data.imported.by_line.filter(l => l.department === dep);
                        if (!lines.length) return null;
                        return (
                          <div key={dep} style={{ marginBottom: 6 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 700, color: "#78350F" }}>
                              <span>{label}</span><span>{money(data.imported[dep])}</span>
                            </div>
                            {lines.map(l => (
                              <div key={l.line} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#92400E", paddingLeft: 10 }}>
                                <span>{l.line}</span><span>{money(l.total)}</span>
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Who earned what: each side's own costs, then the costs nobody can
                      assign to one side, then the total that matches Net Profit above. */}
                  <div style={{ marginTop: 24, background: "#F8FAFC", borderRadius: 10, padding: 16 }}>
                    <div style={{ fontWeight: 700, fontSize: 13, color: "#1E293B", marginBottom: 10 }}>Profit by department</div>
                    {data.by_department && [
                      ["Hotel", data.by_department.hotel, "#6B21A8"],
                      ["Restaurant", data.by_department.restaurant, "#9A3412"],
                    ].map(([name, dep, color]) => (
                      <div key={name} style={{ padding: "6px 0", borderBottom: "1px solid #E2E8F0" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: 700, color }}>
                          <span>{name}</span><span>{money(dep.profit)}</span>
                        </div>
                        <div style={{ fontSize: 11, color: "#64748B" }}>
                          Revenue {money(dep.revenue)} − its own costs {money(dep.cost_total)}
                        </div>
                      </div>
                    ))}
                    {data.by_department && (
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0 2px", fontSize: 13 }}>
                          <span style={{ color: "#64748B" }}>Costs for the whole property (utilities, salaries, …)</span>
                          <span style={{ color: "#B91C1C", fontWeight: 600 }}>−{money(data.by_department.shared.total)}</span>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: 13, fontWeight: 700 }}>
                          <span style={{ color: "#1E293B" }}>Net profit</span>
                          <span style={{ color: data.profit.net >= 0 ? "#1565C0" : "#B91C1C" }}>{money(data.profit.net)}</span>
                        </div>
                        <div style={{ fontSize: 11, color: "#94A3B8", marginTop: 4 }}>
                          These costs serve both the hotel and the restaurant, so they are shown once and not divided.
                          {" "}{data.restaurant_orders} restaurant order(s) in this range.
                        </div>
                      </>
                    )}
                  </div>
                </div>

                <div>
                  <div style={{ fontWeight: 700, fontSize: 14, color: "#1E293B", marginBottom: 14 }}>Expenses by Category</div>
                  {data.expenses.by_category.length === 0 ? (
                    <div style={{ color: "#94A3B8", fontSize: 13, padding: 16 }}>No expenses in this range.</div>
                  ) : data.expenses.by_category.map(c => {
                    const pct = data.expenses.total ? (Number(c.total) / data.expenses.total) * 100 : 0;
                    return (
                      <div key={c.exp_category} style={{ marginBottom: 12 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 4 }}>
                          <span style={{ color: "#475569" }}>{CAT_LABEL[c.exp_category] || c.exp_category}</span>
                          <span style={{ fontWeight: 700, color: "#1E293B" }}>{money(c.total)}</span>
                        </div>
                        <div style={{ background: "#F1F5F9", borderRadius: 4, height: 8 }}>
                          <div style={{ width: `${pct}%`, height: "100%", background: "#EF4444", borderRadius: 4 }} />
                        </div>
                      </div>
                    );
                  })}

                  <div style={{ marginTop: 24, background: "#F8FAFC", borderRadius: 10, padding: 16 }}>
                    <div style={{ fontWeight: 700, fontSize: 13, color: "#1E293B", marginBottom: 10 }}>Profit & Loss</div>
                    {[
                      ["Hotel revenue", money(data.revenue.hotel), "#065F46"],
                      [
                        data.revenue.delivery_charges > 0
                          ? `Restaurant revenue (incl. ${money(data.revenue.delivery_charges)} delivery charges)`
                          : "Restaurant revenue",
                        money(data.revenue.restaurant), "#065F46",
                      ],
                      ["Operating expenses", `(${money(data.expenses.total)})`, "#B91C1C"],
                      ["Agent commissions", `(${money(data.expenses.commissions)})`, "#B91C1C"],
                    ].map(([k, v, c]) => (
                      <div key={k} style={{ display: "flex", justifyContent: "space-between",
                                            padding: "5px 0", fontSize: 13, borderBottom: "1px solid #E2E8F0" }}>
                        <span style={{ color: "#64748B" }}>{k}</span>
                        <span style={{ color: c, fontWeight: 600 }}>{v}</span>
                      </div>
                    ))}
                    <div style={{ display: "flex", justifyContent: "space-between", paddingTop: 10, fontSize: 15, fontWeight: 700 }}>
                      <span style={{ color: "#1E293B" }}>Net Profit</span>
                      <span style={{ color: data.profit.net >= 0 ? "#1565C0" : "#B91C1C" }}>{money(data.profit.net)}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* The property's own daily sheet, in its columns */}
            {tab === "sheet" && sheet && (
              <div style={{ padding: 24 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 6 }}>
                  <div style={{ fontWeight: 700, fontSize: 15, color: "#1E293B", flex: 1 }}>{salesSummaryTitle(from, to)}</div>
                  <button onClick={exportSalesSummaryPdf} style={btn("ghost")}>Download PDF</button>
                  <button onClick={() => downloadSalesSummaryCsv(sheet, from, to)} style={btn("ghost")}>Download Excel</button>
                </div>
                <div style={{ fontSize: 12, color: "#64748B", marginBottom: 14, lineHeight: 1.5 }}>
                  Laid out like the daily sales sheet. Room revenue includes tax, extra guests, late check-out and other bill lines;
                  Restaurant includes food and drinks charged to rooms. Café and Rice &amp; curry come from the old sheets only —
                  since go-live they are part of Restaurant. Days marked <em>old report</em> are from the old sheets. Amounts in LKR.
                  Complimentary is what was given away free of charge, at menu prices — beside the sheet, not in its total.
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 860 }}>
                    <thead><tr style={{ background: "#F8FAFC" }}>
                      {["Date", ...sheet.columns.map(c => c.label), "Total"].map(h =>
                        <th key={h} style={{ ...th, textAlign: h === "Date" ? "left" : "right", textTransform: "uppercase" }}>{h}</th>)}
                      <th style={{ ...th, textAlign: "right", textTransform: "uppercase", color: "#7C3AED" }}
                        title="Given away free of charge, at menu prices. Not in the total.">Complimentary</th>
                    </tr></thead>
                    <tbody>
                      {sheet.days.map(d => (
                        <tr key={d.day} style={{ borderTop: "1px solid #F1F5F9", color: d.total ? "#1E293B" : "#94A3B8" }}>
                          <td style={{ ...td, whiteSpace: "nowrap" }}>
                            {d.day}
                            {d.imported && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 600, color: "#92400E",
                              background: "#FEF3C7", borderRadius: 8, padding: "1px 6px" }}>old report</span>}
                          </td>
                          {sheet.columns.map(c => <td key={c.key} style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>{amount(d[c.key])}</td>)}
                          <td style={{ ...td, textAlign: "right", fontWeight: 700, whiteSpace: "nowrap" }}>{amount(d.total)}</td>
                          <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", color: "#7C3AED" }}
                            title={d.complimentary_orders ? `${d.complimentary_orders} order(s) given away` : undefined}>{amount(d.complimentary)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr style={{ background: "#F1F5F9", fontWeight: 700 }}>
                      <td style={td}>TOTAL</td>
                      {sheet.columns.map(c => <td key={c.key} style={{ ...td, textAlign: "right", fontWeight: 700, whiteSpace: "nowrap" }}>{amount(sheet.totals[c.key])}</td>)}
                      <td style={{ ...td, textAlign: "right", fontWeight: 700, color: "#065F46", whiteSpace: "nowrap" }}>{amount(sheet.totals.total)}</td>
                      <td style={{ ...td, textAlign: "right", fontWeight: 700, color: "#7C3AED", whiteSpace: "nowrap" }}>{amount(sheet.totals.complimentary)}</td>
                    </tr></tfoot>
                  </table>
                </div>
              </div>
            )}

            {/* Daily */}
            {tab === "daily" && (
              <div style={{ padding: 24 }}>
                {data.daily.length === 0 ? (
                  <div style={{ textAlign: "center", color: "#94A3B8", padding: 30 }}>No activity in this range.</div>
                ) : (
                  <>
                    <div style={{ display: "flex", gap: 4, alignItems: "flex-end", height: 170, marginBottom: 24, overflowX: "auto" }}>
                      {data.daily.map(d => (
                        <div key={d.day} style={{ flex: "1 0 26px", display: "flex", flexDirection: "column",
                                                  alignItems: "center", gap: 3, minWidth: 26 }}>
                          <div style={{ display: "flex", gap: 2, alignItems: "flex-end", height: 130 }}>
                            <div title={`Revenue ${money(d.revenue)}`}
                              style={{ width: 9, background: "#1565C0", borderRadius: "3px 3px 0 0",
                                       height: maxDay ? `${(d.revenue / maxDay) * 130}px` : 0, minHeight: d.revenue ? 3 : 0 }} />
                            <div title={`Expenses ${money(d.expenses)}`}
                              style={{ width: 9, background: "#EF4444", borderRadius: "3px 3px 0 0",
                                       height: maxDay ? `${(d.expenses / maxDay) * 130}px` : 0, minHeight: d.expenses ? 3 : 0 }} />
                          </div>
                          <div style={{ fontSize: 9, color: "#94A3B8", whiteSpace: "nowrap" }}>{d.day.slice(5)}</div>
                        </div>
                      ))}
                    </div>
                    <div style={{ display: "flex", gap: 16, fontSize: 12, color: "#64748B", marginBottom: 18 }}>
                      <span><span style={{ display: "inline-block", width: 10, height: 10, background: "#1565C0", borderRadius: 2, marginRight: 5 }} />Revenue</span>
                      <span><span style={{ display: "inline-block", width: 10, height: 10, background: "#EF4444", borderRadius: 2, marginRight: 5 }} />Expenses</span>
                    </div>

                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead><tr style={{ background: "#F8FAFC" }}>
                        {["Date", "Hotel", "Restaurant", "Revenue", "Expenses", "Profit"].map(h => <th key={h} style={th}>{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {[...data.daily].reverse().map(d => (
                          <tr key={d.day} style={{ borderTop: "1px solid #F1F5F9" }}>
                            <td style={{ ...td, fontWeight: 600, color: "#1E293B" }}>
                              {dmy(d.day)}
                              {d.imported && (
                                <span title="From the old sales reports" style={{ marginLeft: 6, fontSize: 10, fontWeight: 600,
                                  color: "#92400E", background: "#FEF3C7", borderRadius: 8, padding: "1px 6px" }}>old report</span>
                              )}
                            </td>
                            <td style={td}>{money(d.hotel)}</td>
                            <td style={td}>{money(d.restaurant)}</td>
                            <td style={{ ...td, fontWeight: 600, color: "#065F46" }}>{money(d.revenue)}</td>
                            <td style={{ ...td, color: "#B91C1C" }}>{money(d.expenses)}</td>
                            <td style={{ ...td, fontWeight: 700, color: d.profit >= 0 ? "#1565C0" : "#B91C1C" }}>{money(d.profit)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
            )}

            {/* Ledger */}
            {/* Orders and deliveries */}
            {tab === "orders" && mix && (
              <div style={{ padding: "16px 20px 20px" }}>
                <div style={{ fontWeight: 700, fontSize: 14, color: "#1E293B", marginBottom: 10 }}>Orders by type</div>
                {!mix.types.length ? (
                  <div style={{ padding: 30, textAlign: "center", color: "#94A3B8" }}>No orders in this range.</div>
                ) : (
                  <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 22 }}>
                    <thead><tr style={{ background: "#F8FAFC" }}>
                      {["Type", "Orders", "Share of orders", "Order value", "Average order"].map(h => <th key={h} style={th}>{h}</th>)}
                    </tr></thead>
                    <tbody>
                      {mix.types.map(t => (
                        <tr key={t.type} style={{ borderTop: "1px solid #F1F5F9" }}>
                          <td style={{ ...td, color: "#1E293B", fontWeight: 600 }}>{TYPE_LABEL[t.type] || t.type}</td>
                          <td style={td}>{t.orders}</td>
                          <td style={td}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <div style={{ background: "#F1F5F9", borderRadius: 4, height: 8, width: 90 }}>
                                <div style={{ width: `${t.orders_pct}%`, height: "100%", background: "#1565C0", borderRadius: 4 }} />
                              </div>
                              {t.orders_pct}%
                            </div>
                          </td>
                          <td style={td}>{money(t.value)}</td>
                          <td style={td}>{money(t.avg_order)}</td>
                        </tr>
                      ))}
                      <tr style={{ borderTop: "2px solid #E2E8F0", fontWeight: 700 }}>
                        <td style={td}>Total</td><td style={td}>{mix.totals.orders}</td><td style={td}>100%</td>
                        <td style={td}>{money(mix.totals.value)}</td><td style={td} />
                      </tr>
                    </tbody>
                  </table>
                )}

                <div style={{ fontWeight: 700, fontSize: 14, color: "#1E293B", marginBottom: 10 }}>
                  Deliveries — {mix.delivery.orders} order(s), {money(mix.delivery.value)}
                </div>
                {!mix.delivery.by_partner.length ? (
                  <div style={{ padding: 20, color: "#94A3B8", fontSize: 13 }}>No deliveries in this range.</div>
                ) : (
                  <>
                    <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 12 }}>
                      <thead><tr style={{ background: "#F8FAFC" }}>
                        {["Delivered by", "Orders", "Order value", "Delivery charges", "Cash still with rider", "Cash handed over"].map(h => <th key={h} style={th}>{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {mix.delivery.by_partner.map(p => (
                          <tr key={p.key} style={{ borderTop: "1px solid #F1F5F9" }}>
                            <td style={{ ...td, color: "#1E293B", fontWeight: 600 }}>{p.partner}</td>
                            <td style={td}>{p.orders}</td>
                            <td style={td}>{money(p.value)}</td>
                            <td style={td}>{money(p.delivery_charges)}</td>
                            <td style={{ ...td, color: p.cod_outstanding > 0 ? "#B91C1C" : undefined, fontWeight: p.cod_outstanding > 0 ? 700 : 400 }}>{money(p.cod_outstanding)}</td>
                            <td style={td}>{money(p.cod_settled)}</td>
                          </tr>
                        ))}
                        <tr style={{ borderTop: "2px solid #E2E8F0", fontWeight: 700 }}>
                          <td style={td}>Total</td><td style={td}>{mix.delivery.orders}</td><td style={td}>{money(mix.delivery.value)}</td>
                          <td style={td}>{money(mix.delivery.delivery_charges)}</td>
                          <td style={td}>{money(mix.delivery.cod_outstanding)}</td><td style={td}>{money(mix.delivery.cod_settled)}</td>
                        </tr>
                      </tbody>
                    </table>
                    <div style={{ fontSize: 12, color: "#64748B" }}>
                      How deliveries were paid:{" "}
                      {mix.delivery.by_payment.map(m => `${String(m.method).replace(/_/g, " ")} ${m.orders} (${money(m.value)})`).join(" · ")}
                    </div>
                  </>
                )}
                <div style={{ marginTop: 14, fontSize: 11, color: "#94A3B8" }}>
                  Counted by the day the order was placed; cancelled orders and room-service charges are left out.
                  Cash-on-delivery money counts as revenue only once the rider hands it over.
                </div>
              </div>
            )}

            {/* Product profit */}
            {tab === "products" && (
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, padding: "14px 20px" }}>
                  <div style={{ fontSize: 12, color: "#64748B" }}>
                    Sales <strong>{money(prodReport?.totals?.sales ?? 0)}</strong> ·
                    Cost <strong style={{ color: "#B91C1C" }}> {money(prodReport?.totals?.cost ?? 0)}</strong> ·
                    Profit <strong style={{ color: "#059669" }}> {money(prodReport?.totals?.profit ?? 0)}</strong> ·
                    Margin <strong> {prodReport?.totals?.margin_pct ?? 0}%</strong>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <select value={prodSort} onChange={e => setProdSort(e.target.value)} style={{ ...input, width: 170 }}>
                      <option value="sales">Biggest sales</option>
                      <option value="profit">Biggest profit</option>
                      <option value="margin">Lowest margin first</option>
                      <option value="units">Most units sold</option>
                      <option value="name">Name A–Z</option>
                    </select>
                    <button onClick={exportProductsCsv} disabled={!prodReport?.products?.length} style={btn("ghost")}>Export</button>
                  </div>
                </div>
                {(() => {
                  const list = (prodReport?.products ?? []).filter(p => p.units > 0);
                  if (!list.length) return null;
                  const costed = list.filter(p => !p.no_cost_set);
                  const best = (arr, f) => arr.reduce((a, b) => (f(b) > f(a) ? b : a), arr[0]);
                  const cards = [
                    ["Best seller", best(list, p => p.units), p => `${p.units} sold`, "#065F46", "#D1FAE5"],
                    costed.length ? ["Makes the most profit", best(costed, p => p.profit), p => `${money(p.profit)} profit`, "#1565C0", "#EFF6FF"] : null,
                    costed.length ? ["Best margin", best(costed, p => p.margin_pct), p => `keeps ${p.margin_pct}% of its price`, "#6B21A8", "#F3E8FF"] : null,
                    costed.some(p => p.profit <= 0) ? ["Losing money", costed.filter(p => p.profit <= 0).sort((a, b) => a.profit - b.profit)[0], p => `${money(p.profit)} on ${p.units} sold`, "#B91C1C", "#FEE2E2"] : null,
                  ].filter(Boolean);
                  return (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 10, margin: "0 20px 12px" }}>
                      {cards.map(([k, p, sub, fg, bg]) => (
                        <div key={k} style={{ background: bg, borderRadius: 10, padding: "10px 14px" }}>
                          <div style={{ fontSize: 10, fontWeight: 700, color: "#64748B", textTransform: "uppercase", letterSpacing: 1 }}>{k}</div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: fg, margin: "3px 0 1px" }}>{p.name}</div>
                          <div style={{ fontSize: 11, color: "#64748B" }}>{sub(p)}</div>
                        </div>
                      ))}
                    </div>
                  );
                })()}
                {prodReport?.totals?.products_without_cost > 0 && (
                  <div style={{ margin: "0 20px 12px", padding: "10px 14px", background: "#FEF3C7", color: "#92400E", borderRadius: 8, fontSize: 12 }}>
                    {prodReport.totals.products_without_cost} product(s) have no cost price set, so their profit shows
                    as if they cost nothing. Add a cost price on the product to correct it.
                  </div>
                )}
                {!prodReport?.products?.length ? (
                  <div style={{ padding: 40, textAlign: "center", color: "#94A3B8" }}>No product sales in this range.</div>
                ) : (
                  <div style={{ maxHeight: 460, overflowY: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead><tr style={{ background: "#F8FAFC", position: "sticky", top: 0 }}>
                        {["Product", "Units", "Sales", "Cost", "Profit", "Margin"].map(h => <th key={h} style={th}>{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {sortedProducts.map(p => (
                          <tr key={p.key} style={{ borderTop: "1px solid #F1F5F9" }}>
                            <td style={{ ...td, color: "#1E293B" }}>
                              {p.name}
                              {p.category && <span style={{ color: "#94A3B8", fontSize: 11 }}> · {p.category}</span>}
                              {p.no_cost_set && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: "#92400E", background: "#FEF3C7", padding: "1px 6px", borderRadius: 8 }}>no cost</span>}
                            </td>
                            <td style={td}>{p.units}</td>
                            <td style={td}>{money(p.sales)}</td>
                            <td style={{ ...td, color: "#B91C1C" }}>{money(p.cost)}</td>
                            <td style={{ ...td, fontWeight: 700, color: p.profit >= 0 ? "#059669" : "#B91C1C" }}>{money(p.profit)}</td>
                            <td style={td}>{p.margin_pct}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div style={{ padding: "10px 20px 16px", fontSize: 11, color: "#94A3B8" }}>
                  Sales are the dish prices before any bill-level discount, service charge, tax or delivery charge.
                  Cost is what the dish cost when it was sold.
                </div>
              </div>
            )}

            {/* Who we owe */}
            {tab === "owed" && (
              <div style={{ padding: "16px 20px 20px" }}>
                <div style={{ fontSize: 12, color: "#64748B", marginBottom: 12 }}>
                  As of today. Suppliers <strong style={{ color: "#B91C1C" }}>{money(payables?.totals?.suppliers ?? 0)}</strong> ·
                  Agent commission <strong style={{ color: "#B91C1C" }}> {money(payables?.totals?.commissions ?? 0)}</strong> ·
                  Total we owe <strong style={{ color: "#B91C1C" }}> {money(payables?.totals?.total ?? 0)}</strong>
                </div>
                {!payables?.suppliers?.length && !payables?.commissions?.length ? (
                  <div style={{ padding: 40, textAlign: "center", color: "#94A3B8" }}>Nothing is owed right now.</div>
                ) : (
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead><tr style={{ background: "#F8FAFC" }}>
                      {["Owed to", "Details", "Oldest unpaid", "Amount owed"].map(h => <th key={h} style={th}>{h}</th>)}
                    </tr></thead>
                    <tbody>
                      {payables.suppliers.map(s => (
                        <tr key={`s${s.sup_id}`} style={{ borderTop: "1px solid #F1F5F9", verticalAlign: "top" }}>
                          <td style={{ ...td, color: "#1E293B", fontWeight: 600 }}>
                            {s.supplier}
                            {s.contact && <div style={{ fontWeight: 400, fontSize: 11, color: "#94A3B8" }}>{s.contact}</div>}
                          </td>
                          <td style={td}>
                            {s.orders.map(o => (
                              <div key={o.po_id} style={{ fontSize: 12 }}>
                                PO#{o.po_id} · {money(o.balance)} still owed of {money(o.total)}
                                {o.days_outstanding != null && <span style={{ color: o.days_outstanding > 30 ? "#B91C1C" : "#94A3B8" }}> · {o.days_outstanding} day(s)</span>}
                              </div>
                            ))}
                          </td>
                          <td style={td}>{s.oldest_unpaid ? dmy(s.oldest_unpaid) : "—"}</td>
                          <td style={{ ...td, fontWeight: 700, color: "#B91C1C" }}>{money(s.owed)}</td>
                        </tr>
                      ))}
                      {payables.commissions.map(c => (
                        <tr key={`c${c.agent_id}`} style={{ borderTop: "1px solid #F1F5F9" }}>
                          <td style={{ ...td, color: "#1E293B", fontWeight: 600 }}>{c.agent}<div style={{ fontWeight: 400, fontSize: 11, color: "#94A3B8" }}>Agent commission</div></td>
                          <td style={td}>{c.records} unpaid record(s)</td>
                          <td style={td}>{c.oldest ? dmy(c.oldest) : "—"}</td>
                          <td style={{ ...td, fontWeight: 700, color: "#B91C1C" }}>{money(c.owed)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div style={{ marginTop: 12, fontSize: 11, color: "#94A3B8" }}>
                  A supplier is owed only for goods that have been received and not fully paid for.
                </div>
              </div>
            )}

            {tab === "ledger" && (
              <div>
                <div style={{ padding: "14px 20px", borderBottom: "1px solid #F1F5F9", display: "flex",
                              gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  {[["all", "All"], ["hotel", "Hotel"], ["restaurant", "Restaurant"],
                    ["expense", "Expenses"], ["commission", "Commissions"]].map(([k, l]) => (
                    <button key={k} onClick={() => setKind(k)}
                      style={{
                        padding: "5px 12px", borderRadius: 20, fontSize: 12, cursor: "pointer",
                        border: kind === k ? "1px solid #1565C0" : "1px solid #E2E8F0",
                        background: kind === k ? "#EFF6FF" : "#fff",
                        color: kind === k ? "#1565C0" : "#64748B", fontWeight: kind === k ? 600 : 400,
                      }}>{l}</button>
                  ))}
                  <div style={{ flex: 1 }} />
                  {ledger && (
                    <div style={{ fontSize: 12, color: "#64748B" }}>
                      In <strong style={{ color: "#059669" }}>{money(ledger.totals.in)}</strong> ·
                      Out <strong style={{ color: "#B91C1C" }}> {money(ledger.totals.out)}</strong> ·
                      Net <strong style={{ color: "#1565C0" }}> {money(ledger.totals.net)}</strong>
                    </div>
                  )}
                </div>
                {!ledger?.transactions?.length ? (
                  <div style={{ padding: 40, textAlign: "center", color: "#94A3B8" }}>No transactions in this range.</div>
                ) : (
                  <div style={{ maxHeight: 460, overflowY: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead><tr style={{ background: "#F8FAFC", position: "sticky", top: 0 }}>
                        {["Date", "Type", "Party", "Reference", "Method", "Amount"].map(h => <th key={h} style={th}>{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {ledger.transactions.map((t, i) => (
                          <tr key={i} style={{ borderTop: "1px solid #F1F5F9" }}>
                            <td style={td}>{dmy(t.at)}</td>
                            <td style={td}>{t.type}</td>
                            <td style={{ ...td, color: "#1E293B" }}>{t.party || "—"}</td>
                            <td style={{ ...td, color: "#94A3B8" }}>{t.reference || "—"}</td>
                            <td style={{ ...td, textTransform: "capitalize" }}>{(t.method || "—").replace(/_/g, " ")}</td>
                            <td style={{ ...td, fontWeight: 700, color: t.direction === "in" ? "#059669" : "#B91C1C" }}>
                              {t.direction === "in" ? "+" : "−"}{money(t.amount)}
                              {t.delivery_charge > 0 && (
                                <div style={{ fontWeight: 400, fontSize: 11, color: "#64748B" }}>
                                  incl. {money(t.delivery_charge)} delivery
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </AppShell>
  );
}

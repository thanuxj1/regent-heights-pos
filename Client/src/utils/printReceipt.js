import { printHtml } from "./printElement";

/**
 * The customer's bill.
 *
 * It printed through a pop-up window, which the browser allows only while a
 * click is still fresh. Printing the bill the moment a payment goes through has
 * no click left to lean on, so the window was blocked and the customer got no
 * receipt. It goes through a hidden frame now, like every other print here.
 */
const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * @param invoice  the bill; branchAddress / branchPhone print under the name when given
 * @param onDone   called once the print window has finished, so another print
 *                 (a kitchen ticket) can follow without cancelling this one
 */
export const printReceipt = (invoice, { onDone } = {}) => {
  const subtotal = Number(invoice.subtotal || 0).toFixed(2);
  const discount = Number(invoice.discount || 0).toFixed(2);
  const tax = Number(invoice.tax || 0).toFixed(2);
  const serviceFee = Number(invoice.serviceFee || 0).toFixed(2);
  const deliveryCharge = Number(invoice.deliveryCharge || 0).toFixed(2);
  const packingCharge = Number(invoice.packingCharge || 0).toFixed(2);
  const total = Number(invoice.total || 0).toFixed(2);

  const page = `
    <html>
      <head>
        <title>Bill ${invoice.invoiceNo ?? invoice.orderId ?? ""}</title>

        <style>
          * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
          }

          body {
            font-family: 'Courier New', monospace;
            width: 320px;
            margin: auto;
            padding: 15px;
            color: #000;
          }

          .header {
            text-align: center;
            margin-bottom: 15px;
          }

          .hotel-name {
            font-size: 22px;
            font-weight: bold;
          }

          .subtitle {
            font-size: 12px;
            color: #555;
          }

          .divider {
            border-top: 1px dashed #000;
            margin: 12px 0;
          }

          .row {
            display: flex;
            justify-content: space-between;
            margin: 6px 0;
            font-size: 14px;
          }

          .label {
            color: #444;
          }

          .value {
            font-weight: 600;
          }

          .summary {
            margin-top: 10px;
          }

          .grand-total {
            font-size: 18px;
            font-weight: bold;
            margin-top: 10px;
            padding-top: 10px;
            border-top: 2px solid #000;
          }

          .payment {
            margin-top: 15px;
            text-align: center;
            border: 1px solid #000;
            padding: 10px;
            font-weight: bold;
            font-size: 15px;
          }

          .footer {
            text-align: center;
            margin-top: 20px;
            font-size: 12px;
          }

          .items {
            margin-top: 10px;
          }

          .item-row {
            display: flex;
            justify-content: space-between;
            font-size: 13px;
            margin: 4px 0;
          }

          @media print {
            body {
              width: 100%;
            }
          }
        </style>
      </head>

      <body>

        <div class="header">
          <!-- Property logo; hides itself if the file hasn't been supplied. -->
          <img src="${window.location.origin}/brand-logo.png" alt=""
               onerror="this.style.display='none'"
               style="max-width:200px;max-height:70px;object-fit:contain;margin-bottom:8px;" />
          <div class="hotel-name">${escapeHtml(invoice.branchName || "Payment Receipt")}</div>
          ${invoice.branchAddress ? `<div class="subtitle">${escapeHtml(invoice.branchAddress)}</div>` : ""}
          ${invoice.branchPhone ? `<div class="subtitle">Tel: ${escapeHtml(invoice.branchPhone)}</div>` : ""}
          <div class="subtitle">${invoice.offline ? "Payment Receipt — saved offline" : "Payment Receipt"}</div>
        </div>

        <div class="divider"></div>

        <div class="row">
          <span class="label">Invoice</span>
          <span class="value">${invoice.orderId}</span>
        </div>

        <div class="row">
          <span class="label">Cashier</span>
          <span class="value">${invoice.cashierName}</span>
        </div>

        ${invoice.customer?.name ? `
        <div class="row">
          <span class="label">Customer</span>
          <span class="value">${escapeHtml(invoice.customer.name)}</span>
        </div>` : ""}
        ${invoice.customer?.phone ? `
        <div class="row">
          <span class="label">Phone</span>
          <span class="value">${escapeHtml(invoice.customer.phone)}</span>
        </div>` : ""}

        <div class="row">
          <span class="label">Date</span>
          <span class="value">${new Date().toLocaleString()}</span>
        </div>

        <div class="divider"></div>

        <div class="items">
          ${invoice.items
            .map(
              (item) => `
                <div class="item-row">
                  <span>${escapeHtml(item.pro_name)} x ${item.qty}</span>
                  <span>LKR ${Number(item.total).toFixed(2)}</span>
                </div>
              `
            )
            .join("")}
        </div>

        <div class="divider"></div>

        <div class="summary">

          <div class="row">
            <span>Subtotal</span>
            <span>LKR ${subtotal}</span>
          </div>

          <div class="row">
            <span>Discount</span>
            <span>${discount}%</span>
          </div>

          ${Number(serviceFee) > 0 ? `
          <div class="row">
            <span>Service Charge</span>
            <span>LKR ${serviceFee}</span>
          </div>
          ` : ""}

          <div class="row">
            <span>Tax</span>
            <span>LKR ${tax}</span>
          </div>

          ${Number(packingCharge) > 0 ? `
          <div class="row">
            <span>Packing Charge</span>
            <span>LKR ${packingCharge}</span>
          </div>
          ` : ""}

          ${Number(deliveryCharge) > 0 ? `
          <div class="row">
            <span>Delivery Charge</span>
            <span>LKR ${deliveryCharge}</span>
          </div>
          ` : ""}

          <div class="row grand-total">
            <span>Total</span>
            <span>LKR ${total}</span>
          </div>

          ${invoice.complimentary ? `
          <div class="row">
            <span>Complimentary</span>
            <span>- LKR ${total}</span>
          </div>
          <div class="row grand-total">
            <span>To pay</span>
            <span>LKR 0.00</span>
          </div>
          ` : ""}

        </div>

        <div class="payment">
          ${invoice.complimentary
            ? `COMPLIMENTARY — FREE OF CHARGE${invoice.complimentary.reason ? `<br/>${escapeHtml(invoice.complimentary.reason)}` : ""}`
            : invoice.credit
            ? `CREDIT — TO BE PAID LATER<br/>${escapeHtml(invoice.credit.customer)}${invoice.credit.phone ? ` · ${escapeHtml(invoice.credit.phone)}` : ""}`
            : invoice.paymentMethod}
        </div>

        <div class="footer">
          <p>Thank You For Your Visit!</p>
          <p>Please Come Again</p>
        </div>

      </body>
    </html>
  `;

  printHtml(page, { title: `Bill ${invoice.invoiceNo ?? invoice.orderId ?? ""}`.trim(), onDone });
};
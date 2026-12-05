// Turn raw myDATA invoices into sell-in rows: who you billed, when, how much.
// NOTE: myDATA income lines carry classification + net/VAT, not product barcode.
// Join on counterpartVat + date to your ERP to get product-level detail.

import { asArray } from "./xml.js";

export function toSellInRows(invoices) {
  const rows = [];
  for (const inv of invoices) {
    const h = inv.invoiceHeader || {};
    const issuer = (inv.issuer || {}).vatNumber;
    const counterpart = (inv.counterpart || {}).vatNumber;
    const summary = inv.invoiceSummary || {};
    rows.push({
      mark: inv.mark,
      uid: inv.uid,
      issuerVat: issuer,
      counterpartVat: counterpart,
      date: h.issueDate,
      invoiceType: h.invoiceType,
      currency: h.currency || "EUR",
      netValue: num(summary.totalNetValue),
      vatValue: num(summary.totalVatAmount),
      grossValue: num(summary.totalGrossValue),
      lineCount: asArray(inv.invoiceDetails).length,
    });
  }
  return rows;
}

export function monthlyByCounterpart(rows) {
  const agg = new Map();
  for (const r of rows) {
    const month = (r.date || "").slice(0, 7); // YYYY-MM
    const key = `${month}|${r.counterpartVat}`;
    const cur = agg.get(key) || { month, counterpartVat: r.counterpartVat, net: 0, gross: 0, invoices: 0 };
    cur.net += r.netValue || 0;
    cur.gross += r.grossValue || 0;
    cur.invoices += 1;
    agg.set(key, cur);
  }
  return [...agg.values()].sort((a, b) => (a.month < b.month ? -1 : 1) || b.gross - a.gross);
}

function num(x) {
  if (x === undefined || x === null || x === "") return 0;
  const v = Number(String(x).replace(",", "."));
  return Number.isFinite(v) ? v : 0;
}

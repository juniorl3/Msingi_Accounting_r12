// Pure logic for purchase orders, goods received, supplier returns (debit notes) and supplier statements. No database access.
import { allocate, mulDiv } from "./itemsCalc.ts";
import { vatFromEntered } from "./vat.ts";
import { AP_ACCOUNT, bucketOf, daysOverdue } from "./partyLogic.ts";
import type { JournalLineInput } from "./ledger.ts";

export const pad = (prefix: string, n: number) => `${prefix}-${String(n).padStart(6, "0")}`;
export const PO_PREFIX = "PO", GRN_PREFIX = "GRN", DN_PREFIX = "DN";
const fmt = (n: number) => n.toLocaleString("en-US");

// ---------- purchase orders ----------
export type PoStatus = "open" | "partial" | "received" | "cancelled";
export const PO_LABEL: Record<PoStatus, string> = { open: "Open", partial: "Part received", received: "Fully received", cancelled: "Cancelled" };
export function poStatus(lines: Array<{ ordered: number; received: number }>, cancelled: boolean): PoStatus {
  if (cancelled) return "cancelled";
  const got = lines.reduce((s, l) => s + Math.min(l.received, l.ordered), 0), want = lines.reduce((s, l) => s + l.ordered, 0);
  return want > 0 && got >= want ? "received" : got > 0 ? "partial" : "open";
}
/** Quantity still to come on a line; never negative. */
export const remainingQty = (ordered: number, received: number) => Math.max(0, ordered - received);
export function checkReceiptQty(name: string, ordered: number, alreadyReceived: number, receiving: number): string | null {
  if (!Number.isSafeInteger(receiving) || receiving <= 0) return `Enter the quantity received of ${name}.`;
  if (receiving > remainingQty(ordered, alreadyReceived)) return `${name}: only ${remainingQty(ordered, alreadyReceived) / 1000} is still due on this order. Raise a new order or change the order quantity first.`;
  return null;
}
/** Expected value of an order line: quantity (milli) x unit cost (TZS, up to 2 decimals). */
export const orderLineValue = (qtyMilli: number, unitCost: number) => mulDiv(qtyMilli, Math.round(unitCost * 100), 100000);

// ---------- landed cost ----------
/** Shares freight, clearing or handling cost across the lines of a receipt in proportion to each line's cost. The parts add up exactly. */
export function addLandedCost(lineTotals: number[], extra: number): number[] {
  if (!Number.isSafeInteger(extra) || extra < 0) throw new Error("Enter the extra cost in whole TZS (0 if none).");
  if (extra === 0) return [...lineTotals];
  const shares = allocate(extra, lineTotals);
  return lineTotals.map((t, i) => t + shares[i]);
}

// ---------- supplier returns / debit notes ----------
export type VatMode = { treatment: string; rate: number; includes: boolean };
/** Splits the credit the supplier agreed to, following the VAT treatment of the bill being credited. */
export function creditSplit(entered: number, v: VatMode) {
  if (!Number.isSafeInteger(entered) || entered <= 0) throw new Error("Enter the credit in whole TZS.");
  if (v.treatment === "standard" && v.rate > 0) return vatFromEntered(entered, v.rate, v.includes);
  return { net: entered, vat: 0, gross: entered };
}
/**
 * Debit-note journal. Dr Payables (gross, reduces what you owe the supplier); Cr Inventory at the stock's own cost; Cr Input VAT.
 * If the supplier credits more or less than the stock cost, the difference goes to Cost of Goods Sold so the books still balance.
 */
export function debitNoteLines(p: { gross: number; vat: number; net: number; cost: number; label: string }): JournalLineInput[] {
  if (p.net + p.vat !== p.gross) throw new Error("The credit and VAT do not add up.");
  const lines: JournalLineInput[] = [{ accountCode: AP_ACCOUNT, debitTzs: p.gross, description: p.label }];
  if (p.cost > 0) lines.push({ accountCode: "1200", creditTzs: p.cost, description: p.label });
  if (p.vat > 0) lines.push({ accountCode: "1300", creditTzs: p.vat, description: `Input VAT reversed · ${p.label}` });
  const diff = p.net - p.cost;
  if (diff > 0) lines.push({ accountCode: "5000", creditTzs: diff, description: `Credit above stock cost · ${p.label}` });
  if (diff < 0) lines.push({ accountCode: "5000", debitTzs: -diff, description: `Stock cost above credit · ${p.label}` });
  return lines;
}
export function checkReturnQty(name: string, received: number, alreadyReturned: number, returning: number): string | null {
  if (!Number.isSafeInteger(returning) || returning <= 0) return `Enter the quantity returned of ${name}.`;
  if (returning > received - alreadyReturned) return `${name}: only ${(received - alreadyReturned) / 1000} of this bill's stock can still be returned.`;
  return null;
}

// ---------- supplier statement ----------
export type StmtBill = { id: number; number: string; date: string; due: string; total: number; description: string; void: boolean };
export type StmtPay = { billId: number; date: string; amount: number; reference: string; isDebitNote: boolean };
export type StmtLine = { date: string; kind: "bill" | "payment" | "debit_note"; ref: string; description: string; charge: number; credit: number; balance: number };
export type SupplierStatement = {
  from: string; to: string; opening: number; lines: StmtLine[]; closing: number; totalCharges: number; totalCredits: number;
  aging: { current: number; d1_30: number; d31_60: number; d61_90: number; d90plus: number; total: number };
};
/**
 * Statement of account for one supplier: what you were billed (charge), what you paid or were credited (credit), and the running balance you owe.
 * The balance at `to` is also split by how overdue each bill is. Reversed bills are left out.
 */
export function buildSupplierStatement(bills: StmtBill[], pays: StmtPay[], from: string, to: string): SupplierStatement {
  const live = bills.filter(b => !b.void), numberOf = new Map(live.map(b => [b.id, b.number]));
  type Ev = { date: string; order: number; line: Omit<StmtLine, "balance"> };
  const evs: Ev[] = [];
  for (const b of live) evs.push({ date: b.date, order: 0, line: { date: b.date, kind: "bill", ref: b.number, description: b.description, charge: b.total, credit: 0 } });
  for (const p of pays) if (numberOf.has(p.billId)) evs.push({ date: p.date, order: 1, line: { date: p.date, kind: p.isDebitNote ? "debit_note" : "payment", ref: p.reference || `Payment of ${numberOf.get(p.billId)}`, description: p.isDebitNote ? `Return credited against ${numberOf.get(p.billId)}` : `Payment of ${numberOf.get(p.billId)}`, charge: 0, credit: p.amount } });
  evs.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
  let bal = 0, opening = 0, totalCharges = 0, totalCredits = 0; const lines: StmtLine[] = [];
  for (const e of evs) {
    if (e.date > to) continue;
    bal += e.line.charge - e.line.credit;
    if (e.date < from) { opening = bal; continue; }
    totalCharges += e.line.charge; totalCredits += e.line.credit;
    lines.push({ ...e.line, balance: bal });
  }
  const aging = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0, total: 0 };
  for (const b of live) {
    if (b.date > to) continue;
    const paid = pays.filter(p => p.billId === b.id && p.date <= to).reduce((s, p) => s + p.amount, 0), open = b.total - paid;
    if (open > 0) { aging[bucketOf(daysOverdue(b.due, to))] += open; aging.total += open; }
  }
  return { from, to, opening, lines, closing: bal, totalCharges, totalCredits, aging };
}
export function statementCsv(supplier: string, s: SupplierStatement): Array<Array<string | number>> {
  return [["SUPPLIER STATEMENT", supplier], ["Period", `${s.from} to ${s.to}`], [], ["Date", "Type", "Reference", "Description", "Billed (TZS)", "Paid / credited (TZS)", "Balance owed (TZS)"],
    ["", "", "", "Opening balance", "", "", s.opening], ...s.lines.map(l => [l.date, l.kind === "bill" ? "Bill" : l.kind === "debit_note" ? "Debit note" : "Payment", l.ref, l.description, l.charge || "", l.credit || "", l.balance]),
    ["", "", "", "Closing balance", s.totalCharges, s.totalCredits, s.closing], [], ["AGEING AT " + s.to], ["Current", "1-30", "31-60", "61-90", "90+", "Total"], [s.aging.current, s.aging.d1_30, s.aging.d31_60, s.aging.d61_90, s.aging.d90plus, s.aging.total]];
}
export const money0 = fmt;

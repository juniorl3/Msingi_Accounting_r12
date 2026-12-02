// Pure financial-intelligence logic: trends, forecast, exceptions, alerts, budgets, customer profit, supplier scorecard.
// No database access. All amounts are whole TZS. Everything here is an ESTIMATE built from the ledger; nothing is a promise.
import { allocate } from "./itemsCalc.ts";

const dayNumber = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };
const addDaysIso = (iso: string, n: number) => new Date((dayNumber(iso) + n) * 86400000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a);
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map(x => (x - m) ** 2))); };
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const pct1 = (n: number) => Math.round(n * 10) / 10;

/** "2026-11" -> the month before it. */
export const prevMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); const d = new Date(Date.UTC(y, mo - 2, 1)); return d.toISOString().slice(0, 7); };
/** The last whole calendar month before `today`. Used for exception checks so a half-finished month never looks like a collapse. */
export const lastCompleteMonth = (today: string) => prevMonth(today.slice(0, 7));

// ---------- trends ----------
export type MonthRow = { month: string; income: number; expenses: number; costOfSales: number; netProfit: number };
export type TrendRow = MonthRow & { incomeChangePct: number | null; netChangePct: number | null; incomeAvg3: number | null; grossMarginPct: number | null };

/** Month-on-month change and a 3-month moving average. Rows must be in month order. */
export function buildTrend(rows: MonthRow[]): TrendRow[] {
  return rows.map((r, i) => {
    const prev = i > 0 ? rows[i - 1] : null;
    const chg = (a: number, b: number | undefined) => (b === undefined || b === 0 ? null : pct1(((a - b) / Math.abs(b)) * 100));
    const win = rows.slice(Math.max(0, i - 2), i + 1);
    return { ...r, incomeChangePct: chg(r.income, prev?.income), netChangePct: chg(r.netProfit, prev?.netProfit), incomeAvg3: win.length === 3 ? Math.round(mean(win.map(x => x.income))) : null, grossMarginPct: r.income > 0 ? pct1(((r.income - r.costOfSales) / r.income) * 100) : null };
  });
}
export type Direction = "up" | "down" | "flat";
/** Compares the last 3 months' income with the 3 months before them. Needs at least 4 months. */
export function incomeDirection(rows: MonthRow[]): { direction: Direction; changePct: number | null } {
  if (rows.length < 4) return { direction: "flat", changePct: null };
  const last = rows.slice(-3), before = rows.slice(-6, -3);
  const a = mean(last.map(r => r.income)), b = mean(before.map(r => r.income));
  if (b <= 0) return { direction: "flat", changePct: null };
  const c = pct1(((a - b) / b) * 100);
  return { direction: c >= 5 ? "up" : c <= -5 ? "down" : "flat", changePct: c };
}

// ---------- cash forecast ----------
export type OpenDoc = { dueDate: string; outstanding: number };
export type ForecastInput = { today: string; openingCash: number; receivables: OpenDoc[]; payables: OpenDoc[]; weeklyRunIn: number; weeklyRunOut: number; weeks?: number };
export type ForecastWeek = { index: number; start: string; end: string; collections: number; supplierPayments: number; runIn: number; runOut: number; net: number; closing: number };
export type Forecast = { weeks: ForecastWeek[]; lowestClosing: number; lowestWeek: number; firstNegativeWeek: number | null; endingCash: number };

/** Average weekly amount from a total over a number of days. */
export const weeklyRate = (total: number, days: number) => (days <= 0 ? 0 : Math.round((total * 7) / days));

/**
 * 13-week (by default) cash forecast.
 * - Open customer invoices are expected in the week they fall due; anything already overdue is expected in week 1.
 * - Open supplier bills are paid in the week they fall due; overdue bills in week 1.
 * - On top of that, the usual weekly cash takings and cash spending (sales paid now, expenses paid now, payroll) continue at their recent average.
 * Customers who pay late, or a change in trading, will move these figures. It is a planning aid, not a prediction.
 */
export function forecastCash(i: ForecastInput): Forecast {
  const n = i.weeks ?? 13;
  const weeks: ForecastWeek[] = [];
  const slot = (due: string) => { const k = Math.floor(daysBetween(i.today, due) / 7); return k < 0 ? 0 : k; };
  const col = new Array(n).fill(0), pay = new Array(n).fill(0);
  for (const d of i.receivables) if (d.outstanding > 0) { const k = slot(d.dueDate); if (k < n) col[k] += d.outstanding; }
  for (const d of i.payables) if (d.outstanding > 0) { const k = slot(d.dueDate); if (k < n) pay[k] += d.outstanding; }
  let cash = i.openingCash, lowest = Infinity, lowestWeek = 1, firstNeg: number | null = null;
  for (let k = 0; k < n; k++) {
    const net = col[k] + i.weeklyRunIn - pay[k] - i.weeklyRunOut;
    cash += net;
    weeks.push({ index: k + 1, start: addDaysIso(i.today, k * 7), end: addDaysIso(i.today, k * 7 + 6), collections: col[k], supplierPayments: pay[k], runIn: i.weeklyRunIn, runOut: i.weeklyRunOut, net, closing: cash });
    if (cash < lowest) { lowest = cash; lowestWeek = k + 1; }
    if (cash < 0 && firstNeg === null) firstNeg = k + 1;
  }
  return { weeks, lowestClosing: n ? lowest : i.openingCash, lowestWeek, firstNegativeWeek: firstNeg, endingCash: cash };
}

// ---------- exceptions ----------
export type Severity = "high" | "medium" | "low";
export type Exception = { kind: "expense_spike" | "income_drop" | "margin_drop" | "duplicate"; severity: Severity; title: string; detail: string; amount: number };
export type AccountMonth = { code: string; name: string; month: string; amount: number };

/** Expense accounts whose spending in `month` is far above their own recent norm. Needs 3+ earlier months with spending. */
export function detectExpenseSpikes(history: AccountMonth[], month: string, minAbs = 50_000): Exception[] {
  const out: Exception[] = [];
  const byCode = new Map<string, AccountMonth[]>();
  for (const h of history) { const a = byCode.get(h.code) ?? []; a.push(h); byCode.set(h.code, a); }
  const prior: string[] = []; let m = month; for (let k = 0; k < 6; k++) { m = prevMonth(m); prior.push(m); }
  for (const [code, rows] of byCode) {
    const cur = rows.find(r => r.month === month)?.amount ?? 0;
    const base = prior.map(p => rows.find(r => r.month === p)?.amount ?? 0);
    if (base.filter(x => x > 0).length < 3 || cur <= 0) continue;
    const mu = mean(base), s = sd(base);
    if (mu <= 0) continue;
    const ratio = cur / mu, z = s === 0 ? Infinity : (cur - mu) / s;
    if (ratio >= 1.5 && cur - mu >= minAbs && z >= 2) {
      out.push({ kind: "expense_spike", severity: ratio >= 3 ? "high" : ratio >= 2 ? "medium" : "low", title: `${rows[0].name} is ${pct1((ratio - 1) * 100)}% above normal`, detail: `${month}: TZS ${fmt(cur)} against a usual TZS ${fmt(mu)} a month (${base.filter(x => x > 0).length} earlier months).`, amount: Math.round(cur - mu) });
    }
  }
  return out.sort((a, b) => b.amount - a.amount);
}

/** Income and gross-margin exceptions for `month` against the 3 months before it. */
export function detectTrendExceptions(rows: MonthRow[], month: string): Exception[] {
  const out: Exception[] = [];
  const cur = rows.find(r => r.month === month); if (!cur) return out;
  const p1 = prevMonth(month), p2 = prevMonth(p1), p3 = prevMonth(p2);
  const prior = [p1, p2, p3].map(p => rows.find(r => r.month === p)).filter((r): r is MonthRow => !!r);
  if (prior.length < 2) return out;
  const mu = mean(prior.map(r => r.income));
  if (mu >= 100_000 && cur.income < mu * 0.7) out.push({ kind: "income_drop", severity: cur.income < mu * 0.5 ? "high" : "medium", title: `Income fell ${pct1((1 - cur.income / mu) * 100)}% below the recent average`, detail: `${month}: TZS ${fmt(cur.income)} against an average of TZS ${fmt(mu)} over the previous ${prior.length} months.`, amount: Math.round(mu - cur.income) });
  const gm = (r: MonthRow) => (r.income > 0 ? ((r.income - r.costOfSales) / r.income) * 100 : null);
  const past = prior.map(gm).filter((x): x is number => x !== null), now = gm(cur);
  if (now !== null && past.length >= 2 && mean(past) - now >= 5) out.push({ kind: "margin_drop", severity: mean(past) - now >= 10 ? "high" : "medium", title: `Gross margin dropped to ${pct1(now)}%`, detail: `It was ${pct1(mean(past))}% on average over the previous ${past.length} months. Check supplier prices, discounts and wastage.`, amount: Math.round(cur.income * ((mean(past) - now) / 100)) });
  return out;
}

export type TxLite = { id: number; date: string; amount: number; description: string; category: string; payment_method: string };
/** Entries that look entered twice: same date, amount, description, category and payment method. */
export function detectDuplicates(txs: TxLite[]): Exception[] {
  const groups = new Map<string, TxLite[]>();
  for (const t of txs) { const k = [t.date, t.amount, t.description.trim().toLowerCase(), t.category, t.payment_method].join("|"); const a = groups.get(k) ?? []; a.push(t); groups.set(k, a); }
  const out: Exception[] = [];
  for (const g of groups.values()) if (g.length >= 2) out.push({ kind: "duplicate", severity: "low", title: `Possible duplicate: ${g[0].description}`, detail: `${g.length} entries on ${g[0].date} for TZS ${fmt(g[0].amount)} (${g[0].payment_method}): TXN-${g.map(x => String(x.id).padStart(6, "0")).join(", TXN-")}.`, amount: g[0].amount * (g.length - 1) });
  return out.sort((a, b) => b.amount - a.amount);
}

// ---------- budgets ----------
export type BudgetLine = { code: string; name: string; type: "income" | "expense"; budget: number; actual: number };
export type BudgetStatus = "ok" | "watch" | "over" | "met" | "below";
export type BudgetResult = BudgetLine & { variance: number; usedPct: number | null; status: BudgetStatus };
/** Expenses: variance is budget minus actual (positive is good); over at 100%, watch at 90%. Income: variance is actual minus budget; met at 100%. */
export function budgetVariance(l: BudgetLine): BudgetResult {
  const usedPct = l.budget > 0 ? pct1((l.actual / l.budget) * 100) : null;
  if (l.type === "expense") return { ...l, variance: l.budget - l.actual, usedPct, status: l.actual > l.budget ? "over" : usedPct !== null && usedPct >= 90 ? "watch" : "ok" };
  return { ...l, variance: l.actual - l.budget, usedPct, status: l.actual >= l.budget ? "met" : "below" };
}
/** Months from `from` to `to` inclusive, as "YYYY-MM". */
export function monthsBetween(from: string, to: string): string[] {
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error("Choose a start month that is not after the end month.");
  const out: string[] = []; let m = from;
  while (m <= to && out.length < 60) { out.push(m); const [y, mo] = m.split("-").map(Number); m = new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7); }
  return out;
}

// ---------- alerts ----------
export type Alert = { severity: Severity; area: "cash" | "customers" | "suppliers" | "stock" | "budget" | "exception"; title: string; detail: string };
export type AlertInput = {
  forecast: Forecast | null; receivables90plus: number; receivablesTotal: number; payablesOverdue: number; payablesOverdueCount: number;
  lowStock: Array<{ name: string; onHand: string; warnAt: string }>; budgets: BudgetResult[]; exceptions: Exception[];
};
const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
export function buildAlerts(i: AlertInput): Alert[] {
  const out: Alert[] = [];
  if (i.forecast?.firstNegativeWeek) out.push({ severity: i.forecast.firstNegativeWeek <= 4 ? "high" : "medium", area: "cash", title: `Cash may run out in week ${i.forecast.firstNegativeWeek}`, detail: `The forecast low point is TZS ${fmt(i.forecast.lowestClosing)} in week ${i.forecast.lowestWeek}. Collect overdue invoices or delay purchases.` });
  if (i.receivables90plus > 0) out.push({ severity: i.receivablesTotal > 0 && i.receivables90plus / i.receivablesTotal >= 0.25 ? "high" : "medium", area: "customers", title: "Customer invoices over 60 days late", detail: `TZS ${fmt(i.receivables90plus)} is more than 60 days overdue${i.receivablesTotal > 0 ? ` (${pct1((i.receivables90plus / i.receivablesTotal) * 100)}% of what customers owe)` : ""}.` });
  if (i.payablesOverdue > 0) out.push({ severity: "medium", area: "suppliers", title: `${i.payablesOverdueCount} supplier bill(s) overdue`, detail: `TZS ${fmt(i.payablesOverdue)} is past its due date. Late payment can cost you credit terms.` });
  if (i.lowStock.length) out.push({ severity: "medium", area: "stock", title: `${i.lowStock.length} item(s) at or below the warning level`, detail: i.lowStock.slice(0, 6).map(s => `${s.name} (${s.onHand}, warn at ${s.warnAt})`).join("; ") + (i.lowStock.length > 6 ? ` and ${i.lowStock.length - 6} more.` : ".") });
  for (const b of i.budgets) {
    if (b.status === "over") out.push({ severity: "medium", area: "budget", title: `${b.name} is over budget`, detail: `Spent TZS ${fmt(b.actual)} of TZS ${fmt(b.budget)} (${b.usedPct}%).` });
    else if (b.status === "watch") out.push({ severity: "low", area: "budget", title: `${b.name} has used ${b.usedPct}% of its budget`, detail: `TZS ${fmt(b.budget - b.actual)} left this month.` });
  }
  for (const e of i.exceptions) out.push({ severity: e.severity, area: "exception", title: e.title, detail: e.detail });
  return out.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

// ---------- profit by customer ----------
export type InvoiceFact = { docId: number; customerId: number; customerName: string; net: number; outstanding: number; eventId: number | null };
export type EventTotal = { eventId: number; net: number; cost: number };
export type CustomerProfit = { customerId: number; name: string; invoices: number; revenue: number; cost: number; profit: number; marginPct: number | null; trackedRevenue: number; untrackedRevenue: number; outstanding: number };

/**
 * Revenue, cost and profit per customer. Cost comes from the stock records of the sale an invoice was raised from, shared across that sale's
 * invoices by amount. Invoices that did not come from a stock sale have no cost on record: their revenue is shown as "cost not tracked" and
 * is left out of the margin. Returns are not netted off.
 */
export function customerProfitability(invoices: InvoiceFact[], events: EventTotal[]): CustomerProfit[] {
  const ev = new Map(events.map(e => [e.eventId, e]));
  const byEvent = new Map<number, InvoiceFact[]>();
  for (const inv of invoices) if (inv.eventId !== null && ev.has(inv.eventId)) { const a = byEvent.get(inv.eventId) ?? []; a.push(inv); byEvent.set(inv.eventId, a); }
  const costOf = new Map<number, number>();
  for (const [id, list] of byEvent) {
    const total = list.reduce((s, x) => s + x.net, 0);
    if (total <= 0) { list.forEach(x => costOf.set(x.docId, 0)); continue; }
    allocate(ev.get(id)!.cost, list.map(x => x.net)).forEach((c, k) => costOf.set(list[k].docId, c));
  }
  const rows = new Map<number, CustomerProfit>();
  for (const inv of invoices) {
    const r = rows.get(inv.customerId) ?? { customerId: inv.customerId, name: inv.customerName, invoices: 0, revenue: 0, cost: 0, profit: 0, marginPct: null, trackedRevenue: 0, untrackedRevenue: 0, outstanding: 0 };
    r.invoices++; r.revenue += inv.net; r.outstanding += inv.outstanding;
    if (costOf.has(inv.docId)) { r.cost += costOf.get(inv.docId)!; r.trackedRevenue += inv.net; } else r.untrackedRevenue += inv.net;
    rows.set(inv.customerId, r);
  }
  for (const r of rows.values()) { r.profit = r.revenue - r.cost; r.marginPct = r.trackedRevenue > 0 ? pct1(((r.trackedRevenue - r.cost) / r.trackedRevenue) * 100) : null; }
  return [...rows.values()].sort((a, b) => b.profit - a.profit || a.name.localeCompare(b.name));
}

// ---------- supplier scorecard ----------
export type BillFact = { id: number; supplierId: number; supplierName: string; date: string; due: string; total: number; outstanding: number; void: boolean };
export type SupplierPayFact = { billId: number; date: string; amount: number; isDebitNote: boolean };
export type SupplierScore = { supplierId: number; name: string; bills: number; billed: number; paid: number; returned: number; outstanding: number; overdue: number; avgDaysToPay: number | null; sharePct: number; lastBill: string };

export function supplierScorecard(bills: BillFact[], pays: SupplierPayFact[], asOf: string): SupplierScore[] {
  const live = bills.filter(b => !b.void), byId = new Map(live.map(b => [b.id, b]));
  const rows = new Map<number, SupplierScore & { wDays: number; wAmt: number }>();
  for (const b of live) {
    const r = rows.get(b.supplierId) ?? { supplierId: b.supplierId, name: b.supplierName, bills: 0, billed: 0, paid: 0, returned: 0, outstanding: 0, overdue: 0, avgDaysToPay: null, sharePct: 0, lastBill: "", wDays: 0, wAmt: 0 };
    r.bills++; r.billed += b.total; r.outstanding += b.outstanding; if (b.outstanding > 0 && b.due < asOf) r.overdue += b.outstanding;
    if (b.date > r.lastBill) r.lastBill = b.date;
    rows.set(b.supplierId, r);
  }
  for (const p of pays) {
    const b = byId.get(p.billId); if (!b) continue;
    const r = rows.get(b.supplierId)!;
    if (p.isDebitNote) r.returned += p.amount; else { r.paid += p.amount; r.wDays += Math.max(0, daysBetween(b.date, p.date)) * p.amount; r.wAmt += p.amount; }
  }
  const spend = [...rows.values()].reduce((s, r) => s + r.billed - r.returned, 0);
  return [...rows.values()].map(({ wDays, wAmt, ...r }) => ({ ...r, avgDaysToPay: wAmt > 0 ? Math.round(wDays / wAmt) : null, sharePct: spend > 0 ? pct1(((r.billed - r.returned) / spend) * 100) : 0 })).sort((a, b) => b.billed - b.returned - (a.billed - a.returned) || a.name.localeCompare(b.name));
}

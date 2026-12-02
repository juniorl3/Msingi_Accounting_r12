// Pure accounting-report logic: comparative periods, account activity summaries and reconciliation arithmetic. No database access.
import type { StatementRow } from "./ledger.ts";

const pct1 = (n: number) => Math.round(n * 10) / 10;
const dayNumber = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };
const isoOf = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);

/** True only for a real calendar date written YYYY-MM-DD (2026-02-31 is rejected). */
export function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// ---------- comparison periods ----------
export type CompareMode = "previous_period" | "previous_year";
export type Range = { from: string; to: string };
/** The same date one year earlier. 29 Feb becomes 28 Feb. */
export function sameDayLastYear(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return `${String(y - 1).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(Math.min(d, m === 2 ? last : d)).padStart(2, "0")}`;
}
/**
 * previous_period: the same number of days straight before `from` (a month is compared with the days before it, not with the same month last year).
 * previous_year: the same dates one year earlier.
 */
export function comparisonRange(r: Range, mode: CompareMode): Range {
  if (!isRealDate(r.from) || !isRealDate(r.to) || r.from > r.to) throw new Error("Choose a start date that is not after the end date.");
  if (mode === "previous_year") return { from: sameDayLastYear(r.from), to: sameDayLastYear(r.to) };
  const span = dayNumber(r.to) - dayNumber(r.from) + 1;
  return { from: isoOf(dayNumber(r.from) - span), to: isoOf(dayNumber(r.from) - 1) };
}

export type CompareRow = { code: string; name: string; current: number; previous: number; change: number; changePct: number | null };
export const changeOf = (current: number, previous: number) => ({ change: current - previous, changePct: previous === 0 ? null : pct1(((current - previous) / Math.abs(previous)) * 100) });
/** Lines up two sets of statement rows by account code. An account that appears in only one period shows 0 in the other. */
export function compareRows(current: StatementRow[], previous: StatementRow[]): CompareRow[] {
  const map = new Map<string, CompareRow>();
  for (const r of current) map.set(r.code, { code: r.code, name: r.name, current: r.amount, previous: 0, ...changeOf(r.amount, 0) });
  for (const r of previous) { const c = map.get(r.code); const cur = c?.current ?? 0; map.set(r.code, { code: r.code, name: c?.name ?? r.name, current: cur, previous: r.amount, ...changeOf(cur, r.amount) }); }
  return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
}
export const totalRow = (name: string, current: number, previous: number): CompareRow => ({ code: "", name, current, previous, ...changeOf(current, previous) });

// ---------- account activity ----------
export type ActivityLine = { date: string; debit: number; credit: number; sourceType: string };
export type MonthActivity = { month: string; debits: number; credits: number; net: number; closing: number };
export type SourceActivity = { sourceType: string; entries: number; debits: number; credits: number };
export const SOURCE_LABEL: Record<string, string> = {
  manual: "Manual journal", transaction: "Income / expense records", invoice: "Sales invoices", bill: "Supplier bills", payment: "Payments and credits", reversal: "Reversals", year_end_close: "Year-end close", payroll: "Payroll", payroll_remittance: "Payroll remittances",
  salary_advance: "Salary advances", salary_advance_repayment: "Advance repayments", stock_opening: "Opening stock", stock_cogs: "Cost of goods sold", stock_adjustment: "Stock adjustments", stock_return: "Sales refunds", stock_return_cogs: "Refunded stock cost",
};
const natural = (normal: "debit" | "credit", d: number, c: number) => (normal === "debit" ? d - c : c - d);
/** Month-by-month movement with a running closing balance. Months with no activity are included so gaps are visible. */
export function monthlyActivity(lines: ActivityLine[], opening: number, normal: "debit" | "credit", from: string, to: string): MonthActivity[] {
  const by = new Map<string, { d: number; c: number }>();
  for (const l of lines) { const k = l.date.slice(0, 7); const v = by.get(k) ?? { d: 0, c: 0 }; v.d += l.debit; v.c += l.credit; by.set(k, v); }
  const out: MonthActivity[] = []; let bal = opening;
  let [y, m] = from.slice(0, 7).split("-").map(Number); const [ey, em] = to.slice(0, 7).split("-").map(Number);
  while ((y < ey || (y === ey && m <= em)) && out.length < 120) {
    const k = `${y}-${String(m).padStart(2, "0")}`, v = by.get(k) ?? { d: 0, c: 0 }, net = natural(normal, v.d, v.c);
    bal += net; out.push({ month: k, debits: v.d, credits: v.c, net, closing: bal });
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}
export function activityBySource(lines: ActivityLine[]): SourceActivity[] {
  const by = new Map<string, SourceActivity>();
  for (const l of lines) { const v = by.get(l.sourceType) ?? { sourceType: l.sourceType, entries: 0, debits: 0, credits: 0 }; v.entries++; v.debits += l.debit; v.credits += l.credit; by.set(l.sourceType, v); }
  return [...by.values()].sort((a, b) => b.debits + b.credits - (a.debits + a.credits));
}

// ---------- account reconciliation ----------
export type RecLine = { lineId: number; date: string; entryNumber: string; description: string; debit: number; credit: number; amount: number };
/** The amount a ledger line adds to the account's own balance (debit-normal accounts add debits). */
export const lineAmount = (normal: "debit" | "credit", debit: number, credit: number) => natural(normal, debit, credit);
export type RecState = { clearedBalance: number; difference: number; ok: boolean; unclearedTotal: number };
/**
 * Where a reconciliation stands. `clearedOpening` is the balance of lines already cleared in earlier reconciliations. The ticked lines are added to it and
 * the result must equal the statement balance. Overdrawn bank balances are entered as negative numbers.
 */
export function reconciliationState(statementBalance: number, clearedOpening: number, ticked: RecLine[], all: RecLine[]): RecState {
  const clearedBalance = clearedOpening + ticked.reduce((s, l) => s + l.amount, 0);
  const tickedIds = new Set(ticked.map(l => l.lineId));
  return { clearedBalance, difference: statementBalance - clearedBalance, ok: statementBalance === clearedBalance, unclearedTotal: all.filter(l => !tickedIds.has(l.lineId)).reduce((s, l) => s + l.amount, 0) };
}
/**
 * Suggests a set of lines whose total equals `target`, for the common case of one or two items that explain a difference.
 * Looks for a single line, then any pair. Returns line ids, or null if nothing matches.
 */
export function explainDifference(target: number, lines: RecLine[]): number[] | null {
  if (target === 0) return [];
  const one = lines.find(l => l.amount === target); if (one) return [one.lineId];
  const seen = new Map<number, number>();
  for (const l of lines) { const need = target - l.amount; const other = seen.get(need); if (other !== undefined) return [other, l.lineId]; seen.set(l.amount, l.lineId); }
  return null;
}

// ---------- cash-flow statement (indirect method) ----------
export const CASH_CODES = ["1000", "1010", "1020"];
export type Movement = { code: string; name: string; type: "asset" | "liability" | "equity"; debit: number; credit: number };
export type CashLine = { code: string; name: string; amount: number };
export type CashFlow = {
  profit: number; workingCapital: CashLine[]; operating: number; investing: CashLine[]; totalInvesting: number; financing: CashLine[]; totalFinancing: number;
  netChange: number; openingCash: number; closingCash: number; difference: number; reconciled: boolean;
};
/** Assets 1500-1999 are treated as long-term (investing); liabilities 2500-2999 as long-term funding (financing). The default chart has neither. */
const isLongAsset = (c: string) => /^1[5-9]/.test(c);
const isLongLiability = (c: string) => /^2[5-9]/.test(c);
/**
 * Indirect cash-flow statement. `movements` are the period's debit/credit totals for every balance-sheet account except cash itself.
 * Each movement is turned into its effect on cash, so net change in cash must equal closing minus opening cash; `reconciled` says whether it does.
 */
export function buildCashFlow(profit: number, movements: Movement[], openingCash: number, closingCash: number): CashFlow {
  const wc: CashLine[] = [], inv: CashLine[] = [], fin: CashLine[] = [];
  for (const m of movements) {
    const effect = m.credit - m.debit; // for any non-cash account, credits bring cash in and debits take it out
    if (effect === 0) continue;
    const label = m.type === "asset" ? (effect < 0 ? `Increase in ${m.name}` : `Decrease in ${m.name}`) : m.type === "liability" ? (effect > 0 ? `Increase in ${m.name}` : `Decrease in ${m.name}`) : (effect > 0 ? `${m.name}: money in` : `${m.name}: money out`);
    const line = { code: m.code, name: label, amount: effect };
    if (m.type === "equity" || (m.type === "liability" && isLongLiability(m.code))) fin.push(line); else if (m.type === "asset" && isLongAsset(m.code)) inv.push(line); else wc.push(line);
  }
  const sum = (xs: CashLine[]) => xs.reduce((s, x) => s + x.amount, 0);
  const operating = profit + sum(wc), netChange = operating + sum(inv) + sum(fin), difference = (closingCash - openingCash) - netChange;
  return { profit, workingCapital: wc, operating, investing: inv, totalInvesting: sum(inv), financing: fin, totalFinancing: sum(fin), netChange, openingCash, closingCash, difference, reconciled: difference === 0 };
}

// ---------- year-end closing entry ----------
export type PlBalance = { code: string; name: string; type: "income" | "expense"; net: number }; // net = credits - debits through the closing date
export type ClosingLine = { accountCode: string; description: string; debitTzs?: number; creditTzs?: number };
export const RETAINED_EARNINGS = "3100";
/** Zeroes every income and expense balance and carries the result to retained earnings. Returns null when there is nothing to close. */
export function buildClosingLines(rows: PlBalance[]): { lines: ClosingLine[]; netProfit: number } | null {
  const lines: ClosingLine[] = []; let dr = 0, cr = 0;
  for (const r of rows) {
    if (r.net > 0) { lines.push({ accountCode: r.code, description: `Close ${r.name}`, debitTzs: r.net }); dr += r.net; }
    else if (r.net < 0) { lines.push({ accountCode: r.code, description: `Close ${r.name}`, creditTzs: -r.net }); cr += -r.net; }
  }
  if (lines.length === 0) return null;
  const netProfit = dr - cr;
  if (netProfit > 0) lines.push({ accountCode: RETAINED_EARNINGS, description: "Profit for the year to retained earnings", creditTzs: netProfit });
  else if (netProfit < 0) lines.push({ accountCode: RETAINED_EARNINGS, description: "Loss for the year to retained earnings", debitTzs: -netProfit });
  else return lines.length >= 2 ? { lines, netProfit: 0 } : null;
  return { lines, netProfit };
}

// Financial intelligence queries. Everything is read from the ledger and the sub-ledgers; only budgets are stored here.
import { db, withTransaction } from "./db.ts";
import { NOT_CLOSING } from "./ledger.ts";
import { getActiveBusiness } from "./business.ts";
import { getDocuments } from "./parties.ts";
import { daysOverdue } from "./partyLogic.ts";
import { fmtQty } from "./itemsCalc.ts";
import { buildAlerts, buildTrend, budgetVariance, customerProfitability, detectDuplicates, detectExpenseSpikes, detectTrendExceptions, forecastCash, incomeDirection, lastCompleteMonth, monthsBetween, supplierScorecard, weeklyRate } from "./insightsCalc.ts";
import type { Alert, AccountMonth, BudgetResult, CustomerProfit, Direction, Exception, Forecast, MonthRow, SupplierScore, TrendRow } from "./insightsCalc.ts";

const CASH = ["1000", "1010", "1020"];
const dayNumber = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };
const monthStart = (month: string) => `${month}-01`;
const monthEnd = (month: string) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const shiftMonth = (month: string, by: number) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7); };

export async function initialiseInsights() {
  const d = await db();
  await d.execute("CREATE TABLE IF NOT EXISTS budgets(business_id INTEGER NOT NULL,account_code TEXT NOT NULL,month TEXT NOT NULL,amount_tzs INTEGER NOT NULL CHECK(amount_tzs>=0),PRIMARY KEY(business_id,account_code,month))");
}

// ---------- budgets ----------
/** Sets the same monthly budget for an income or expense account over a range of months. An amount of 0 removes the budget for those months. */
export async function saveBudget(accountCode: string, fromMonth: string, toMonth: string, amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("Enter the monthly budget in whole TZS (0 removes it).");
  const months = monthsBetween(fromMonth, toMonth), biz = await getActiveBusiness();
  await withTransaction(async tx => {
    const a = (await tx.select<Array<{ account_type: string }>>("SELECT account_type FROM accounts WHERE code=? AND is_active=1", [accountCode]))[0];
    if (!a || (a.account_type !== "income" && a.account_type !== "expense")) throw new Error("Choose an income or expense account.");
    for (const m of months) {
      if (amount === 0) await tx.execute("DELETE FROM budgets WHERE business_id=? AND account_code=? AND month=?", [biz.id, accountCode, m]);
      else await tx.execute("INSERT INTO budgets(business_id,account_code,month,amount_tzs) VALUES(?,?,?,?) ON CONFLICT(business_id,account_code,month) DO UPDATE SET amount_tzs=excluded.amount_tzs", [biz.id, accountCode, m, amount]);
    }
    await tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('UPDATE','budget',?,?)", [accountCode, JSON.stringify({ fromMonth, toMonth, amount, months: months.length })]);
  });
}
export async function getBudgetVsActual(month: string): Promise<BudgetResult[]> {
  const d = await db(), biz = await getActiveBusiness();
  const rows = await d.select<Array<{ code: string; name: string; type: "income" | "expense"; budget: number; actual: number }>>(
    `SELECT b.account_code code,a.name,a.account_type type,b.amount_tzs budget,
       COALESCE((SELECT SUM(CASE WHEN a.account_type='income' THEN l.credit_tzs-l.debit_tzs ELSE l.debit_tzs-l.credit_tzs END) FROM journal_lines l JOIN journal_entries j ON j.id=l.journal_entry_id
         WHERE l.account_id=a.id AND j.status IN ('posted','reversed') AND ${NOT_CLOSING} AND strftime('%Y-%m',j.entry_date)=b.month),0) actual
     FROM budgets b JOIN accounts a ON a.code=b.account_code WHERE b.business_id=? AND b.month=? ORDER BY a.account_type DESC,a.code`, [biz.id, month]);
  return rows.map(r => budgetVariance({ ...r, budget: Number(r.budget), actual: Number(r.actual) }));
}

// ---------- overview ----------
export type InsightsReport = {
  asOf: string; examinedMonth: string; trend: TrendRow[]; direction: Direction; directionChangePct: number | null;
  forecast: Forecast; basis: { openingCash: number; weeklyRunIn: number; weeklyRunOut: number; historyDays: number; lowConfidence: boolean; openInvoices: number; openBills: number };
  exceptions: Exception[]; alerts: Alert[]; budgets: BudgetResult[];
};

export async function getInsights(today: string): Promise<InsightsReport> {
  const d = await db(), biz = await getActiveBusiness();
  const thisMonth = today.slice(0, 7), first = shiftMonth(thisMonth, -11), examined = lastCompleteMonth(today);

  // monthly income / expenses / cost of sales, with empty months filled in so the trend has no gaps
  const raw = await d.select<Array<{ month: string; income: number; expenses: number; cost: number }>>(
    `SELECT strftime('%Y-%m',j.entry_date) month,
       COALESCE(SUM(CASE WHEN a.account_type='income' THEN l.credit_tzs-l.debit_tzs ELSE 0 END),0) income,
       COALESCE(SUM(CASE WHEN a.account_type='expense' THEN l.debit_tzs-l.credit_tzs ELSE 0 END),0) expenses,
       COALESCE(SUM(CASE WHEN a.account_type='expense' AND a.code LIKE '5%' THEN l.debit_tzs-l.credit_tzs ELSE 0 END),0) cost
     FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id JOIN accounts a ON a.id=l.account_id
     WHERE j.status IN ('posted','reversed') AND ${NOT_CLOSING} AND j.entry_date>=? AND j.entry_date<=? GROUP BY month ORDER BY month`, [monthStart(first), monthEnd(thisMonth)]);
  const byMonth = new Map(raw.map(r => [r.month, r]));
  const firstActive = raw[0]?.month ?? thisMonth;
  const monthly: MonthRow[] = monthsBetween(firstActive, thisMonth).map(m => { const r = byMonth.get(m); const income = Number(r?.income ?? 0), expenses = Number(r?.expenses ?? 0); return { month: m, income, expenses, costOfSales: Number(r?.cost ?? 0), netProfit: income - expenses }; });
  const trend = buildTrend(monthly), dir = incomeDirection(monthly.filter(r => r.month <= examined));

  // exceptions
  const acct = await d.select<AccountMonth[]>(
    `SELECT a.code,a.name,strftime('%Y-%m',j.entry_date) month,COALESCE(SUM(l.debit_tzs-l.credit_tzs),0) amount
     FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id JOIN accounts a ON a.id=l.account_id
     WHERE j.status IN ('posted','reversed') AND ${NOT_CLOSING} AND a.account_type='expense' AND j.entry_date>=? AND j.entry_date<=? GROUP BY a.id,month`, [monthStart(shiftMonth(examined, -6)), monthEnd(examined)]);
  const txs = await d.select<Array<{ id: number; date: string; amount: number; description: string; category: string; payment_method: string }>>(
    `SELECT t.id,t.date,t.amount,t.description,t.category,t.payment_method FROM transactions t
     WHERE t.date>=? AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.source_type='transaction' AND j.source_id=CAST(t.id AS TEXT) AND j.status='reversed')`, [new Date((dayNumber(today) - 60) * 86400000).toISOString().slice(0, 10)]);
  const exceptions = [...detectExpenseSpikes(acct.map(a => ({ ...a, amount: Number(a.amount) })), examined), ...detectTrendExceptions(monthly, examined), ...detectDuplicates(txs.map(t => ({ ...t, amount: Number(t.amount) })))];

  // cash forecast
  const bal = await d.select<Array<{ b: number }>>(`SELECT COALESCE(SUM(l.debit_tzs-l.credit_tzs),0) b FROM journal_lines l JOIN accounts a ON a.id=l.account_id JOIN journal_entries j ON j.id=l.journal_entry_id WHERE a.code IN (${CASH.map(() => "?").join(",")}) AND j.status IN ('posted','reversed') AND j.entry_date<=?`, [...CASH, today]);
  const openingCash = Number(bal[0]?.b ?? 0);
  const [invoices, bills] = [(await getDocuments({ docType: "invoice" })).filter(x => x.status === "open" && x.outstanding_tzs > 0), (await getDocuments({ docType: "bill" })).filter(x => x.status === "open" && x.outstanding_tzs > 0)];
  const winStart = new Date((dayNumber(today) - 90) * 86400000).toISOString().slice(0, 10);
  const rate = (await d.select<Array<{ cin: number; cout: number; first: string | null }>>(
    `SELECT COALESCE(SUM(CASE WHEN a.code IN ('1000','1010','1020') THEN l.debit_tzs ELSE 0 END),0) cin,COALESCE(SUM(CASE WHEN a.code IN ('1000','1010','1020') THEN l.credit_tzs ELSE 0 END),0) cout,MIN(j.entry_date) first
     FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id JOIN accounts a ON a.id=l.account_id
     LEFT JOIN journal_entries o ON j.source_type='reversal' AND o.id=CAST(j.source_id AS INTEGER)
     WHERE j.status IN ('posted','reversed') AND j.entry_date>=? AND j.entry_date<=? AND j.source_type<>'payment' AND NOT (j.source_type='reversal' AND o.source_type='payment')`, [winStart, today]))[0];
  const firstDay = rate?.first ?? today, historyDays = Math.max(1, dayNumber(today) - dayNumber(firstDay) + 1), window = Math.min(90, historyDays);
  const weeklyRunIn = weeklyRate(Number(rate?.cin ?? 0), window), weeklyRunOut = weeklyRate(Number(rate?.cout ?? 0), window);
  const forecast = forecastCash({ today, openingCash, receivables: invoices.map(x => ({ dueDate: x.due_date, outstanding: x.outstanding_tzs })), payables: bills.map(x => ({ dueDate: x.due_date, outstanding: x.outstanding_tzs })), weeklyRunIn, weeklyRunOut });

  // alerts
  const low = await d.select<Array<{ name: string; qty_milli: number; reorder_milli: number; unit: string }>>("SELECT name,qty_milli,reorder_milli,unit FROM items WHERE business_id=? AND kind='stock' AND is_active=1 AND reorder_milli>0 AND qty_milli<=reorder_milli ORDER BY name", [biz.id]);
  const budgets = await getBudgetVsActual(thisMonth);
  const sum = (xs: Array<{ outstanding_tzs: number }>) => xs.reduce((s, x) => s + x.outstanding_tzs, 0);
  const lateBills = bills.filter(b => daysOverdue(b.due_date, today) > 0);
  const alerts = buildAlerts({ forecast, receivables90plus: sum(invoices.filter(x => daysOverdue(x.due_date, today) > 60)), receivablesTotal: sum(invoices), payablesOverdue: sum(lateBills), payablesOverdueCount: lateBills.length,
    lowStock: low.map(l => ({ name: l.name, onHand: `${fmtQty(l.qty_milli)} ${l.unit}`, warnAt: fmtQty(l.reorder_milli) })), budgets, exceptions });
  return { asOf: today, examinedMonth: examined, trend, direction: dir.direction, directionChangePct: dir.changePct, forecast,
    basis: { openingCash, weeklyRunIn, weeklyRunOut, historyDays, lowConfidence: historyDays < 28, openInvoices: sum(invoices), openBills: sum(bills) }, exceptions, alerts, budgets };
}

/** Just the alerts, for a badge or banner. */
export async function getAlertCount(today: string): Promise<{ high: number; total: number }> {
  const r = await getInsights(today);
  return { high: r.alerts.filter(a => a.severity === "high").length, total: r.alerts.length };
}

// ---------- customers and suppliers ----------
export async function getCustomerProfitability(from: string, to: string): Promise<CustomerProfit[]> {
  const d = await db();
  const invoices = (await getDocuments({ docType: "invoice" })).filter(x => x.status !== "void" && x.doc_date >= from && x.doc_date <= to);
  const ev = await d.select<Array<{ doc_id: number; event_id: number | null }>>(
    `SELECT x.id doc_id,(SELECT e.id FROM stock_event_links l JOIN stock_events e ON e.id=l.event_id AND e.kind='sale' AND e.voided=0 WHERE l.journal_entry_id=x.journal_entry_id LIMIT 1) event_id FROM documents x WHERE x.doc_type='invoice'`);
  const eventOf = new Map(ev.map(e => [e.doc_id, e.event_id]));
  const totals = await d.select<Array<{ eventId: number; net: number; cost: number }>>("SELECT event_id eventId,SUM(net_tzs) net,SUM(cost_tzs) cost FROM sale_lines GROUP BY event_id");
  return customerProfitability(invoices.map(x => ({ docId: x.id, customerId: x.party_id, customerName: x.party_name, net: x.net_tzs, outstanding: x.outstanding_tzs, eventId: eventOf.get(x.id) ?? null })), totals.map(t => ({ eventId: t.eventId, net: Number(t.net), cost: Number(t.cost) })));
}

export async function getSupplierScores(from: string, to: string): Promise<SupplierScore[]> {
  const d = await db();
  const bills = (await getDocuments({ docType: "bill" })).filter(b => b.doc_date >= from && b.doc_date <= to);
  const ids = new Set(bills.map(b => b.id));
  const pays = await d.select<Array<{ document_id: number; pay_date: string; amount_tzs: number; account_code: string }>>(
    "SELECT y.document_id,y.pay_date,y.amount_tzs,y.account_code FROM doc_payments y JOIN journal_entries j ON j.id=y.journal_entry_id WHERE j.status='posted'");
  return supplierScorecard(bills.map(b => ({ id: b.id, supplierId: b.party_id, supplierName: b.party_name, date: b.doc_date, due: b.due_date, total: b.total_tzs, outstanding: b.outstanding_tzs, void: b.status === "void" })),
    pays.filter(p => ids.has(p.document_id)).map(p => ({ billId: p.document_id, date: p.pay_date, amount: p.amount_tzs, isDebitNote: p.account_code === "1200" })), to);
}

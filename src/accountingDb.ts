// Accounting improvements: comparative statements, account activity reports, account reconciliation and posting validation.
// Everything is read from the ledger. The only new stored data is the reconciliation record (which ledger lines were matched to a statement).
import { databaseStatus, db, withTransaction } from "./db.ts";
import { getIncomeStatement, getBalanceSheet, NOT_CLOSING } from "./ledger.ts";
import type { AccountType, IntegrityCheck } from "./ledger.ts";
import { activityBySource, buildCashFlow, CASH_CODES, changeOf, compareRows, comparisonRange, isRealDate, lineAmount, monthlyActivity, reconciliationState, totalRow } from "./accountingCalc.ts";
import type { ActivityLine, CashFlow, CompareMode, CompareRow, MonthActivity, Range, RecLine, SourceActivity } from "./accountingCalc.ts";

export async function initialiseAccounting() {
  const d = await db();
  await d.execute(`CREATE TABLE IF NOT EXISTS account_reconciliations(id INTEGER PRIMARY KEY AUTOINCREMENT,account_code TEXT NOT NULL,statement_date TEXT NOT NULL,statement_balance_tzs INTEGER NOT NULL,ledger_balance_tzs INTEGER NOT NULL,items INTEGER NOT NULL,note TEXT NOT NULL DEFAULT '',created_by INTEGER,undone INTEGER NOT NULL DEFAULT 0 CHECK(undone IN (0,1)),undo_reason TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS reconciliation_items(reconciliation_id INTEGER NOT NULL REFERENCES account_reconciliations(id),journal_line_id INTEGER NOT NULL UNIQUE REFERENCES journal_lines(id),PRIMARY KEY(reconciliation_id,journal_line_id))`);
  await d.execute("CREATE INDEX IF NOT EXISTS idx_recon_account ON account_reconciliations(account_code,id)");
}

// ---------- comparative statements ----------
export type ComparativeIncome = {
  current: Range; previous: Range; mode: CompareMode; income: CompareRow[]; costOfSales: CompareRow[]; operatingExpenses: CompareRow[];
  totals: { income: CompareRow; costOfSales: CompareRow; grossProfit: CompareRow; operatingExpenses: CompareRow; netProfit: CompareRow };
};
export async function getComparativeIncome(from: string, to: string, mode: CompareMode): Promise<ComparativeIncome> {
  const prev = comparisonRange({ from, to }, mode);
  const [a, b] = await Promise.all([getIncomeStatement(from, to), getIncomeStatement(prev.from, prev.to)]);
  return {
    current: { from, to }, previous: prev, mode, income: compareRows(a.income, b.income), costOfSales: compareRows(a.costOfSales, b.costOfSales), operatingExpenses: compareRows(a.operatingExpenses, b.operatingExpenses),
    totals: { income: totalRow("Total income", a.totalIncome, b.totalIncome), costOfSales: totalRow("Cost of goods sold", a.totalCostOfSales, b.totalCostOfSales), grossProfit: totalRow("Gross profit", a.grossProfit, b.grossProfit),
      operatingExpenses: totalRow("Operating expenses", a.totalOperatingExpenses, b.totalOperatingExpenses), netProfit: totalRow("Net profit / (loss)", a.netProfit, b.netProfit) },
  };
}
export type ComparativeBalance = {
  asOf: string; previousAsOf: string; assets: CompareRow[]; liabilities: CompareRow[]; equity: CompareRow[];
  totals: { assets: CompareRow; liabilities: CompareRow; equity: CompareRow; liabilitiesAndEquity: CompareRow };
};
/** The balance sheet at the end of the period against the balance sheet at the end of the comparison period. */
export async function getComparativeBalance(from: string, to: string, mode: CompareMode): Promise<ComparativeBalance> {
  const prev = comparisonRange({ from, to }, mode);
  const [a, b] = await Promise.all([getBalanceSheet(to), getBalanceSheet(prev.to)]);
  // Profit to date is part of equity because no year-end close exists yet; it appears as its own line so both columns still add up.
  const eqA = [...a.equity, { code: "—", name: "Profit to date (not yet closed)", amount: a.currentEarnings }], eqB = [...b.equity, { code: "—", name: "Profit to date (not yet closed)", amount: b.currentEarnings }];
  return { asOf: to, previousAsOf: prev.to, assets: compareRows(a.assets, b.assets), liabilities: compareRows(a.liabilities, b.liabilities), equity: compareRows(eqA, eqB),
    totals: { assets: totalRow("Total assets", a.totalAssets, b.totalAssets), liabilities: totalRow("Total liabilities", a.totalLiabilities, b.totalLiabilities), equity: totalRow("Total equity", a.totalEquity, b.totalEquity), liabilitiesAndEquity: totalRow("Total liabilities and equity", a.totalLiabilitiesAndEquity, b.totalLiabilitiesAndEquity) } };
}

// ---------- cash-flow statement ----------
export type CashFlowReport = { from: string; to: string; flow: CashFlow; cashAccounts: Array<{ code: string; name: string; opening: number; closing: number }> };
/** Indirect-method cash-flow statement built from the ledger. The result says whether it ties to the change in cash; it is never forced to. */
export async function getCashFlow(from: string, to: string): Promise<CashFlowReport> {
  if (!isRealDate(from) || !isRealDate(to) || from > to) throw new Error("Choose a start date that is not after the end date.");
  const d = await db();
  const cashSql = CASH_CODES.map(c => `'${c}'`).join(",");
  const profit = (await getIncomeStatement(from, to)).netProfit;
  const mov = await d.select<Array<{ code: string; name: string; type: "asset" | "liability" | "equity"; debit: number; credit: number }>>(
    `SELECT a.code,a.name,a.account_type type,COALESCE(SUM(l.debit_tzs),0) debit,COALESCE(SUM(l.credit_tzs),0) credit FROM accounts a JOIN journal_lines l ON l.account_id=a.id JOIN journal_entries j ON j.id=l.journal_entry_id
     WHERE a.account_type IN ('asset','liability','equity') AND a.code NOT IN (${cashSql}) AND j.status IN ('posted','reversed') AND j.entry_date>=? AND j.entry_date<=? AND ${NOT_CLOSING} GROUP BY a.id ORDER BY a.code`, [from, to]);
  const cash = await d.select<Array<{ code: string; name: string; opening: number; closing: number }>>(
    `SELECT a.code,a.name,
       COALESCE(SUM(CASE WHEN j.entry_date<? THEN l.debit_tzs-l.credit_tzs ELSE 0 END),0) opening,
       COALESCE(SUM(CASE WHEN j.entry_date<=? THEN l.debit_tzs-l.credit_tzs ELSE 0 END),0) closing
     FROM accounts a LEFT JOIN journal_lines l ON l.account_id=a.id LEFT JOIN journal_entries j ON j.id=l.journal_entry_id AND j.status IN ('posted','reversed')
     WHERE a.code IN (${cashSql}) GROUP BY a.id ORDER BY a.code`, [from, to]);
  const accounts = cash.map(c => ({ code: c.code, name: c.name, opening: Number(c.opening), closing: Number(c.closing) }));
  const opening = accounts.reduce((s, c) => s + c.opening, 0), closing = accounts.reduce((s, c) => s + c.closing, 0);
  return { from, to, flow: buildCashFlow(profit, mov.map(m => ({ ...m, debit: Number(m.debit), credit: Number(m.credit) })), opening, closing), cashAccounts: accounts };
}

// ---------- account activity ----------
export type ActivityRow = { date: string; entryNumber: string; entryId: number; description: string; lineDescription: string | null; sourceType: string; status: string; debit: number; credit: number; balance: number };
export type AccountActivity = {
  account: { code: string; name: string; type: AccountType; normal: "debit" | "credit" }; from: string; to: string; opening: number; closing: number; debits: number; credits: number;
  rows: ActivityRow[]; monthly: MonthActivity[]; bySource: SourceActivity[];
};
export async function getAccountActivity(code: string, from: string, to: string): Promise<AccountActivity> {
  if (!isRealDate(from) || !isRealDate(to) || from > to) throw new Error("Choose a start date that is not after the end date.");
  const d = await db();
  const a = (await d.select<Array<{ code: string; name: string; account_type: AccountType; normal_balance: "debit" | "credit" }>>("SELECT code,name,account_type,normal_balance FROM accounts WHERE code=?", [code]))[0];
  if (!a) throw new Error("Account not found.");
  const op = (await d.select<Array<{ d: number; c: number }>>(
    `SELECT COALESCE(SUM(l.debit_tzs),0) d,COALESCE(SUM(l.credit_tzs),0) c FROM journal_lines l JOIN journal_entries j ON j.id=l.journal_entry_id JOIN accounts x ON x.id=l.account_id
     WHERE x.code=? AND j.status IN ('posted','reversed') AND j.entry_date<?`, [code, from]))[0];
  const opening = lineAmount(a.normal_balance, Number(op?.d ?? 0), Number(op?.c ?? 0));
  const lines = await d.select<Array<{ entry_date: string; entry_number: string; entry_id: number; description: string; line_description: string | null; source_type: string; status: string; debit_tzs: number; credit_tzs: number }>>(
    `SELECT j.entry_date,j.entry_number,j.id entry_id,j.description,l.description line_description,j.source_type,j.status,l.debit_tzs,l.credit_tzs
     FROM journal_lines l JOIN journal_entries j ON j.id=l.journal_entry_id JOIN accounts x ON x.id=l.account_id
     WHERE x.code=? AND j.status IN ('posted','reversed') AND j.entry_date>=? AND j.entry_date<=? ORDER BY j.entry_date,j.id,l.id`, [code, from, to]);
  let bal = opening, debits = 0, credits = 0;
  const rows: ActivityRow[] = lines.map(l => { bal += lineAmount(a.normal_balance, l.debit_tzs, l.credit_tzs); debits += l.debit_tzs; credits += l.credit_tzs; return { date: l.entry_date, entryNumber: l.entry_number, entryId: l.entry_id, description: l.description, lineDescription: l.line_description, sourceType: l.source_type, status: l.status, debit: l.debit_tzs, credit: l.credit_tzs, balance: bal }; });
  const al: ActivityLine[] = rows.map(r => ({ date: r.date, debit: r.debit, credit: r.credit, sourceType: r.sourceType }));
  return { account: { code: a.code, name: a.name, type: a.account_type, normal: a.normal_balance }, from, to, opening, closing: bal, debits, credits, rows, monthly: monthlyActivity(al, opening, a.normal_balance, from, to), bySource: activityBySource(al) };
}

// ---------- account reconciliation ----------
export type ReconcilableAccount = { code: string; name: string; type: AccountType; normal: "debit" | "credit" };
export async function listReconcilableAccounts(): Promise<ReconcilableAccount[]> {
  const d = await db();
  const r = await d.select<Array<{ code: string; name: string; account_type: AccountType; normal_balance: "debit" | "credit" }>>("SELECT code,name,account_type,normal_balance FROM accounts WHERE is_active=1 AND account_type IN ('asset','liability') ORDER BY code");
  return r.map(x => ({ code: x.code, name: x.name, type: x.account_type, normal: x.normal_balance }));
}
export type Worksheet = { account: ReconcilableAccount; statementDate: string; lastReconciled: { date: string; balance: number } | null; clearedOpening: number; ledgerBalance: number; lines: RecLine[] };
export async function getReconciliationWorksheet(code: string, statementDate: string): Promise<Worksheet> {
  if (!isRealDate(statementDate)) throw new Error("Enter the statement date.");
  const d = await db();
  const acc = (await listReconcilableAccounts()).find(a => a.code === code);
  if (!acc) throw new Error("Choose an asset or liability account (cash, bank, mobile money, payables and so on).");
  const last = (await d.select<Array<{ statement_date: string; statement_balance_tzs: number }>>("SELECT statement_date,statement_balance_tzs FROM account_reconciliations WHERE account_code=? AND undone=0 ORDER BY id DESC LIMIT 1", [code]))[0];
  const cleared = (await d.select<Array<{ d: number; c: number }>>(
    `SELECT COALESCE(SUM(l.debit_tzs),0) d,COALESCE(SUM(l.credit_tzs),0) c FROM reconciliation_items i JOIN account_reconciliations r ON r.id=i.reconciliation_id AND r.undone=0 JOIN journal_lines l ON l.id=i.journal_line_id JOIN accounts x ON x.id=l.account_id WHERE x.code=?`, [code]))[0];
  const led = (await d.select<Array<{ d: number; c: number }>>(
    `SELECT COALESCE(SUM(l.debit_tzs),0) d,COALESCE(SUM(l.credit_tzs),0) c FROM journal_lines l JOIN journal_entries j ON j.id=l.journal_entry_id JOIN accounts x ON x.id=l.account_id WHERE x.code=? AND j.status IN ('posted','reversed') AND j.entry_date<=?`, [code, statementDate]))[0];
  const lines = await d.select<Array<{ id: number; entry_date: string; entry_number: string; description: string; line_description: string | null; debit_tzs: number; credit_tzs: number }>>(
    `SELECT l.id,j.entry_date,j.entry_number,j.description,l.description line_description,l.debit_tzs,l.credit_tzs FROM journal_lines l JOIN journal_entries j ON j.id=l.journal_entry_id JOIN accounts x ON x.id=l.account_id
     WHERE x.code=? AND j.status IN ('posted','reversed') AND j.entry_date<=? AND NOT EXISTS (SELECT 1 FROM reconciliation_items i JOIN account_reconciliations r ON r.id=i.reconciliation_id AND r.undone=0 WHERE i.journal_line_id=l.id)
     ORDER BY j.entry_date,j.id,l.id`, [code, statementDate]);
  return { account: acc, statementDate, lastReconciled: last ? { date: last.statement_date, balance: Number(last.statement_balance_tzs) } : null,
    clearedOpening: lineAmount(acc.normal, Number(cleared?.d ?? 0), Number(cleared?.c ?? 0)), ledgerBalance: lineAmount(acc.normal, Number(led?.d ?? 0), Number(led?.c ?? 0)),
    lines: lines.map(l => ({ lineId: l.id, date: l.entry_date, entryNumber: l.entry_number, description: l.line_description ? `${l.description} · ${l.line_description}` : l.description, debit: l.debit_tzs, credit: l.credit_tzs, amount: lineAmount(acc.normal, l.debit_tzs, l.credit_tzs) })) };
}
/** Finishes a reconciliation. Refused unless the ticked lines, added to what earlier reconciliations already cleared, equal the statement balance exactly. */
export async function saveReconciliation(i: { code: string; statementDate: string; statementBalance: number; lineIds: number[]; note?: string; userId?: number }) {
  if (!Number.isSafeInteger(i.statementBalance)) throw new Error("Enter the statement balance in whole TZS.");
  const ws = await getReconciliationWorksheet(i.code, i.statementDate);
  if (ws.lastReconciled && i.statementDate < ws.lastReconciled.date) throw new Error(`This account was already reconciled to ${ws.lastReconciled.date}. Use a later statement date, or undo the last reconciliation first.`);
  const byId = new Map(ws.lines.map(l => [l.lineId, l]));
  const ids = [...new Set(i.lineIds)];
  const ticked = ids.map(id => { const l = byId.get(id); if (!l) throw new Error("A selected entry is not available (it may already be reconciled, or is dated after the statement)."); return l; });
  const st = reconciliationState(i.statementBalance, ws.clearedOpening, ticked, ws.lines);
  if (!st.ok) throw new Error(`The ticked entries come to TZS ${st.clearedBalance.toLocaleString("en-US")} but the statement says TZS ${i.statementBalance.toLocaleString("en-US")}. Difference: TZS ${st.difference.toLocaleString("en-US")}.`);
  return withTransaction(async tx => {
    const ins = await tx.execute("INSERT INTO account_reconciliations(account_code,statement_date,statement_balance_tzs,ledger_balance_tzs,items,note,created_by) VALUES(?,?,?,?,?,?,?)", [i.code, i.statementDate, i.statementBalance, ws.ledgerBalance, ticked.length, (i.note ?? "").trim(), i.userId ?? null]);
    const id = Number(ins.lastInsertId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("The reconciliation could not be saved.");
    for (const l of ticked) await tx.execute("INSERT INTO reconciliation_items(reconciliation_id,journal_line_id) VALUES(?,?)", [id, l.lineId]);
    await tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('RECONCILE','account',?,?)", [i.code, JSON.stringify({ reconciliation: id, statementDate: i.statementDate, statementBalance: i.statementBalance, items: ticked.length, ledgerBalance: ws.ledgerBalance })]);
    return { id, items: ticked.length, ledgerBalance: ws.ledgerBalance, unreconciledLedgerDifference: ws.ledgerBalance - i.statementBalance };
  });
}
export type ReconciliationRecord = { id: number; statementDate: string; statementBalance: number; ledgerBalance: number; items: number; note: string; undone: boolean; undoReason: string; createdAt: string };
export async function listReconciliations(code: string): Promise<ReconciliationRecord[]> {
  const d = await db();
  const r = await d.select<Array<{ id: number; statement_date: string; statement_balance_tzs: number; ledger_balance_tzs: number; items: number; note: string; undone: number; undo_reason: string; created_at: string }>>(
    "SELECT id,statement_date,statement_balance_tzs,ledger_balance_tzs,items,note,undone,undo_reason,created_at FROM account_reconciliations WHERE account_code=? ORDER BY id DESC LIMIT 50", [code]);
  return r.map(x => ({ id: x.id, statementDate: x.statement_date, statementBalance: Number(x.statement_balance_tzs), ledgerBalance: Number(x.ledger_balance_tzs), items: x.items, note: x.note, undone: !!x.undone, undoReason: x.undo_reason, createdAt: x.created_at }));
}
/** Undoes only the most recent reconciliation of an account; its entries become unreconciled again. The record stays, marked undone, with the reason. */
export async function undoLastReconciliation(code: string, reason: string) {
  if (!reason.trim()) throw new Error("A reason is required.");
  await withTransaction(async tx => {
    const last = (await tx.select<Array<{ id: number }>>("SELECT id FROM account_reconciliations WHERE account_code=? AND undone=0 ORDER BY id DESC LIMIT 1", [code]))[0];
    if (!last) throw new Error("There is no reconciliation to undo.");
    await tx.execute("DELETE FROM reconciliation_items WHERE reconciliation_id=?", [last.id]);
    await tx.execute("UPDATE account_reconciliations SET undone=1,undo_reason=? WHERE id=?", [reason.trim(), last.id]);
    await tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('RECONCILE_UNDO','account',?,?)", [code, JSON.stringify({ reconciliation: last.id, reason: reason.trim() })]);
  });
}

// ---------- posting validation: operational records against the ledger ----------
// reconcile.ts already proves invoices, bills, payments and transactions agree with their own journals, and the control accounts agree with the sub-ledgers.
// These checks cover the rest: journals that point at records that do not exist, records whose journal was reversed behind their back, and stock events with no journal.
const SOURCE_TABLES: Record<string, { table: string; idCol: string; cast?: boolean }> = {
  transaction: { table: "transactions", idCol: "id", cast: true }, invoice: { table: "documents", idCol: "id", cast: true }, bill: { table: "documents", idCol: "id", cast: true }, payment: { table: "doc_payments", idCol: "id", cast: true },
  stock_opening: { table: "stock_events", idCol: "id", cast: true }, stock_cogs: { table: "stock_events", idCol: "id", cast: true }, stock_adjustment: { table: "stock_events", idCol: "id", cast: true }, stock_return: { table: "stock_events", idCol: "id", cast: true }, stock_return_cogs: { table: "stock_events", idCol: "id", cast: true },
  year_end_close: { table: "fiscal_closes", idCol: "id", cast: true }, salary_advance: { table: "employees", idCol: "id", cast: true }, salary_advance_repayment: { table: "employees", idCol: "id", cast: true }, payroll: { table: "payroll_runs", idCol: "period" },
};
const NO_SOURCE_RECORD = new Set(["manual", "reversal", "payroll_remittance"]);
const refList = (xs: string[]) => xs.slice(0, 5).join(", ") + (xs.length > 5 ? ` and ${xs.length - 5} more` : "");
async function tableExists(name: string) { const d = await db(); return ((await d.select<Array<{ n: number }>>("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name=?", [name]))[0]?.n ?? 0) > 0; }

export async function postingChecks(): Promise<IntegrityCheck[]> {
  const d = await db(), out: IntegrityCheck[] = [];
  // 1. every journal that says it came from a record points at a record that exists
  const missing: string[] = [], unknown: string[] = [];
  const types = await d.select<Array<{ source_type: string }>>("SELECT DISTINCT source_type FROM journal_entries WHERE status IN ('posted','reversed')");
  for (const { source_type } of types) {
    if (NO_SOURCE_RECORD.has(source_type)) continue;
    const m = SOURCE_TABLES[source_type];
    if (!m) { const ex = await d.select<Array<{ entry_number: string }>>("SELECT entry_number FROM journal_entries WHERE source_type=? LIMIT 3", [source_type]); unknown.push(...ex.map(e => `${e.entry_number} (${source_type})`)); continue; }
    if (!(await tableExists(m.table))) continue;
    const rows = await d.select<Array<{ entry_number: string }>>(
      `SELECT j.entry_number FROM journal_entries j WHERE j.source_type=? AND j.status IN ('posted','reversed') AND (j.source_id IS NULL OR NOT EXISTS (SELECT 1 FROM ${m.table} s WHERE ${m.cast ? `CAST(s.${m.idCol} AS TEXT)` : `s.${m.idCol}`}=j.source_id))`, [source_type]);
    missing.push(...rows.map(r => r.entry_number));
  }
  out.push({ name: "Every ledger posting points to the record it came from", ok: missing.length === 0, detail: missing.length ? `These journals refer to a record that no longer exists: ${refList(missing)}.` : "No orphaned postings." });
  out.push({ name: "Every ledger posting has a recognised source", ok: unknown.length === 0, detail: unknown.length ? `Unrecognised source on: ${refList(unknown)}.` : "All postings come from a known part of the program or a manual journal." });
  // 2. payroll runs and salary advances still have a live journal
  for (const [name, table, label] of [["Every payroll run is backed by a posted journal", "payroll_runs", "payroll run"], ["Every salary advance is backed by a posted journal", "salary_advances", "salary advance"]] as const) {
    if (!(await tableExists(table))) continue;
    const bad = await d.select<Array<{ id: number }>>(`SELECT p.id FROM ${table} p LEFT JOIN journal_entries j ON j.id=p.journal_id WHERE j.id IS NULL OR j.status<>'posted'`);
    out.push({ name, ok: bad.length === 0, detail: bad.length ? `${bad.length} ${label}(s) whose journal is missing or was reversed on the Journal entries page: #${bad.slice(0, 5).map(b => b.id).join(", #")}.` : `All ${label}s agree with the ledger.` });
  }
  // 3. salary advances outstanding agree with Employee Salary Advances (1340)
  if (await tableExists("salary_advances")) {
    const adv = (await d.select<Array<{ a: number }>>("SELECT COALESCE(SUM(l.debit_tzs-l.credit_tzs),0) a FROM journal_lines l JOIN journal_entries j ON j.id=l.journal_entry_id JOIN accounts x ON x.id=l.account_id WHERE x.code='1340' AND j.status IN ('posted','reversed')"))[0];
    const issued = (await d.select<Array<{ s: number }>>("SELECT COALESCE(SUM(p.amount),0) s FROM salary_advances p JOIN journal_entries j ON j.id=p.journal_id WHERE j.status='posted'"))[0];
    const ledgerBal = Number(adv?.a ?? 0), issuedTotal = Number(issued?.s ?? 0);
    out.push({ name: "Salary advance balance never exceeds the advances issued", ok: ledgerBal <= issuedTotal && ledgerBal >= 0, detail: ledgerBal <= issuedTotal && ledgerBal >= 0 ? `Ledger balance TZS ${ledgerBal.toLocaleString("en-US")} of TZS ${issuedTotal.toLocaleString("en-US")} issued.` : `Ledger balance TZS ${ledgerBal.toLocaleString("en-US")} against TZS ${issuedTotal.toLocaleString("en-US")} issued. Check repayments and manual journals on account 1340.` });
  }
  // 4. stock events that moved value have a posted journal
  if (await tableExists("stock_events")) {
    const bad = await d.select<Array<{ id: number }>>(
      `SELECT e.id FROM stock_events e WHERE e.voided=0 AND e.kind<>'void' AND NOT (e.kind='opening' AND e.note='Opening stock already in the books') AND EXISTS (SELECT 1 FROM stock_moves m WHERE m.event_id=e.id AND m.value_tzs<>0)
       AND NOT EXISTS (SELECT 1 FROM stock_event_links l JOIN journal_entries j ON j.id=l.journal_entry_id WHERE l.event_id=e.id AND j.status IN ('posted','reversed'))`);
    out.push({ name: "Every stock movement that changed stock value has a ledger journal", ok: bad.length === 0, detail: bad.length ? `Stock event(s) without a journal: ${refList(bad.map(b => `STK-${String(b.id).padStart(6, "0")}`))}.` : "All valued stock movements are posted." });
  }
  // 5. no posting is dated on an impossible day
  const badDate = (await d.select<Array<{ entry_number: string; entry_date: string }>>("SELECT entry_number,entry_date FROM journal_entries WHERE status IN ('posted','reversed')")).filter(r => !isRealDate(r.entry_date));
  out.push({ name: "Every journal has a real calendar date", ok: badDate.length === 0, detail: badDate.length ? `Check: ${refList(badDate.map(b => `${b.entry_number} (${b.entry_date})`))}.` : "All dates are valid." });
  // 6. journal numbers are all final, and year-end closes are intact
  const tmp = await d.select<Array<{ id: number }>>("SELECT id FROM journal_entries WHERE entry_number LIKE 'TMP-%'");
  out.push({ name: "Every journal has its final number", ok: tmp.length === 0, detail: tmp.length ? `${tmp.length} journal(s) still carry a temporary number.` : "All journal numbers are final." });
  const closes = await d.select<Array<{ id: number; closed_through: string; status: string | null }>>("SELECT c.id,c.closed_through,j.status FROM fiscal_closes c LEFT JOIN journal_entries j ON j.id=c.journal_id WHERE c.undone=0");
  const brokenClose = closes.filter(c => c.status !== "posted");
  const lock = (await d.select<Array<{ l: string | null }>>("SELECT locked_through l FROM period_lock WHERE id=1"))[0]?.l ?? null;
  const closedDates = closes.map(c => c.closed_through).sort();
  const lastClose = closedDates.length ? closedDates[closedDates.length - 1] : null;
  const lockOk = !lastClose || (lock !== null && lock >= lastClose);
  out.push({ name: "Year-end closes are intact and the period lock covers them", ok: brokenClose.length === 0 && lockOk, detail: brokenClose.length ? `Closing journal missing or reversed for close #${brokenClose.map(c => c.id).join(", #")}.` : !lockOk ? `The books were closed through ${lastClose} but the lock is ${lock ?? "off"}.` : closes.length ? `${closes.length} year-end close(s); locked through ${lock}.` : "No year-end close yet." });
  // 7. the database itself: the answer comes from the Rust layer that owns the single connection; a failure to answer is a failure of the check
  try {
    const st = await databaseStatus();
    const stuck = st.openTransaction && (st.openTransactionAgeMs ?? 0) > 30_000;
    const trouble = st.forcedRollbacks + st.rollbackFailures + st.commitFailures;
    const bad = !st.reachable || st.connections !== 1 || st.quickCheckOk === false || stuck || trouble > 0;
    const parts: string[] = [];
    if (!st.reachable) parts.push(`the database layer did not answer (${st.error ?? "no reason given"})`);
    else {
      parts.push(st.connections === 1 ? "one connection" : `${st.connections} connections reported (expected 1)`);
      parts.push(st.journalMode ? `journal mode ${st.journalMode}` : "journal mode not read");
      parts.push(st.quickCheckOk === true ? "SQLite check passed" : st.quickCheckOk === false ? `SQLite check reported: ${st.quickCheck}` : "SQLite check not run (a save was in progress)");
      if (st.openTransaction) parts.push(`a save has been open for ${Math.round((st.openTransactionAgeMs ?? 0) / 1000)} s${stuck ? " (too long: it will be rolled back when something else needs the database)" : ""}`);
      parts.push(`${st.forcedRollbacks} abandoned save(s) rolled back, ${st.rollbackFailures} rollback problem(s), ${st.commitFailures} failed commit(s) since Msingi started`);
      if (st.problems.length) parts.push(`latest: ${st.problems[st.problems.length - 1].what}`);
    }
    out.push({ name: "Database connection is healthy", ok: !bad, detail: parts.join("; ") + "." });
  } catch (e) { out.push({ name: "Database connection is healthy", ok: false, detail: `The check could not run: ${e instanceof Error ? e.message : e}` }); }
  return out;
}

export { changeOf };

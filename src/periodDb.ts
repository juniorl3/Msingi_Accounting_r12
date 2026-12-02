// Period lock and year-end close. A lock stops any new posting dated on or before the lock date. A year-end close moves the year's profit or loss to retained
// earnings with one balanced journal and then locks the year. Profit-and-loss reports leave closing entries out (see NOT_CLOSING in ledger.ts).
import { db, withTransaction } from "./db.ts";
import { insertJournal, reverseJournalEntry } from "./ledger.ts";
import { buildClosingLines, isRealDate } from "./accountingCalc.ts";
import type { PlBalance } from "./accountingCalc.ts";

const pad = (n: number) => String(n).padStart(2, "0");
const todayIso = () => { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`; };
const fmt = (n: number) => n.toLocaleString("en-US");

export type FiscalClose = { id: number; closedThrough: string; netProfit: number; journalId: number | null; undone: boolean; undoReason: string; createdAt: string };
type CloseRow = { id: number; closed_through: string; net_profit_tzs: number; journal_id: number | null; undone: number; undo_reason: string; created_at: string };
const toClose = (r: CloseRow): FiscalClose => ({ id: r.id, closedThrough: r.closed_through, netProfit: Number(r.net_profit_tzs), journalId: r.journal_id, undone: !!r.undone, undoReason: r.undo_reason, createdAt: r.created_at });

export async function getPeriodStatus(): Promise<{ lockedThrough: string | null; closes: FiscalClose[] }> {
  const d = await db();
  const lock = (await d.select<Array<{ l: string | null }>>("SELECT locked_through l FROM period_lock WHERE id=1"))[0]?.l ?? null;
  const rows = await d.select<CloseRow[]>("SELECT id,closed_through,net_profit_tzs,journal_id,undone,undo_reason,created_at FROM fiscal_closes ORDER BY id DESC LIMIT 50");
  return { lockedThrough: lock, closes: rows.map(toClose) };
}

/** Moves the lock date. Nothing can be posted on or before it. The lock cannot be moved back past a year-end close; reopen that year instead. */
export async function setPeriodLock(i: { date: string | null; reason: string; userId?: number; today?: string }) {
  if (!i.reason.trim()) throw new Error("A reason is required.");
  const today = i.today ?? todayIso();
  if (i.date !== null) {
    if (!isRealDate(i.date)) throw new Error("Enter a real date.");
    if (i.date > today) throw new Error("The lock date cannot be in the future. It would block every posting until then.");
  }
  return withTransaction(async tx => {
    const last = (await tx.select<CloseRow[]>("SELECT id,closed_through,net_profit_tzs,journal_id,undone,undo_reason,created_at FROM fiscal_closes WHERE undone=0 ORDER BY closed_through DESC LIMIT 1"))[0];
    if (last && (i.date === null || i.date < last.closed_through)) throw new Error(`The year closed through ${last.closed_through} is locked by its year-end close. Use Reopen year to go back before that date.`);
    const before = (await tx.select<Array<{ l: string | null }>>("SELECT locked_through l FROM period_lock WHERE id=1"))[0]?.l ?? null;
    await tx.execute("UPDATE period_lock SET locked_through=?,updated_at=CURRENT_TIMESTAMP WHERE id=1", [i.date]);
    await tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('PERIOD_LOCK','period','lock',?)", [JSON.stringify({ from: before, to: i.date, reason: i.reason.trim(), userId: i.userId ?? null })]);
    return { lockedThrough: i.date, previous: before };
  });
}

export type ClosePreview = { through: string; rows: PlBalance[]; netProfit: number; income: number; expenses: number };
/** What closing through a date would do: every income and expense balance still open at that date. */
export async function previewClose(through: string): Promise<ClosePreview> {
  if (!isRealDate(through)) throw new Error("Enter a real date.");
  const d = await db();
  const raw = await d.select<Array<{ code: string; name: string; type: "income" | "expense"; net: number }>>(
    `SELECT a.code,a.name,a.account_type type,COALESCE(SUM(l.credit_tzs-l.debit_tzs),0) net FROM accounts a JOIN journal_lines l ON l.account_id=a.id JOIN journal_entries j ON j.id=l.journal_entry_id
     WHERE a.account_type IN ('income','expense') AND j.status IN ('posted','reversed') AND j.entry_date<=? GROUP BY a.id HAVING net<>0 ORDER BY a.code`, [through]);
  const rows = raw.map(r => ({ ...r, net: Number(r.net) }));
  const income = rows.filter(r => r.type === "income").reduce((s, r) => s + r.net, 0), expenses = -rows.filter(r => r.type === "expense").reduce((s, r) => s + r.net, 0);
  return { through, rows, netProfit: rows.reduce((s, r) => s + r.net, 0), income, expenses };
}

/** Closes the books through a date: one balanced journal dated on that date moves profit or loss to retained earnings (3100), then the period is locked. */
export async function closeYear(i: { through: string; userId?: number; today?: string }) {
  if (!isRealDate(i.through)) throw new Error("Enter a real date.");
  const today = i.today ?? todayIso();
  if (i.through > today) throw new Error("A year cannot be closed before it has ended.");
  return withTransaction(async tx => {
    const last = (await tx.select<CloseRow[]>("SELECT id,closed_through,net_profit_tzs,journal_id,undone,undo_reason,created_at FROM fiscal_closes WHERE undone=0 ORDER BY closed_through DESC LIMIT 1"))[0];
    if (last && i.through <= last.closed_through) throw new Error(`The books are already closed through ${last.closed_through}. Choose a later date.`);
    const lock = (await tx.select<Array<{ l: string | null }>>("SELECT locked_through l FROM period_lock WHERE id=1"))[0]?.l ?? null;
    if (lock && i.through <= lock) throw new Error(`The period lock already covers ${lock}. Choose a later date.`);
    const raw = await tx.select<Array<{ code: string; name: string; type: "income" | "expense"; net: number }>>(
      `SELECT a.code,a.name,a.account_type type,COALESCE(SUM(l.credit_tzs-l.debit_tzs),0) net FROM accounts a JOIN journal_lines l ON l.account_id=a.id JOIN journal_entries j ON j.id=l.journal_entry_id
       WHERE a.account_type IN ('income','expense') AND j.status IN ('posted','reversed') AND j.entry_date<=? GROUP BY a.id HAVING net<>0 ORDER BY a.code`, [i.through]);
    const built = buildClosingLines(raw.map(r => ({ ...r, net: Number(r.net) })));
    if (!built) throw new Error("There is nothing to close: every income and expense account is already zero at that date.");
    const ins = await tx.execute("INSERT INTO fiscal_closes(closed_through,net_profit_tzs,created_by) VALUES(?,?,?)", [i.through, built.netProfit, i.userId ?? null]);
    const id = Number(ins.lastInsertId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("The year-end close could not be saved.");
    const j = await insertJournal({ date: i.through, description: `Year-end close through ${i.through}`, sourceType: "year_end_close", sourceId: String(id), lines: built.lines }, tx);
    await tx.execute("UPDATE fiscal_closes SET journal_id=? WHERE id=?", [j.id, id]);
    await tx.execute("UPDATE period_lock SET locked_through=?,updated_at=CURRENT_TIMESTAMP WHERE id=1", [i.through]);
    await tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('CLOSE_YEAR','fiscal_close',?,?)", [String(id), JSON.stringify({ through: i.through, netProfit: built.netProfit, journal: j.entryNumber, previousLock: lock, userId: i.userId ?? null })]);
    return { id, journalId: j.id, entryNumber: j.entryNumber, netProfit: built.netProfit, lines: built.lines.length };
  });
}

/** Undoes the most recent year-end close: its journal is reversed, the lock goes back to the previous close (or off) and the profit and loss accounts carry their balances again. */
export async function reopenYear(i: { reason: string; userId?: number }) {
  if (!i.reason.trim()) throw new Error("A reason is required.");
  return withTransaction(async tx => {
    const last = (await tx.select<CloseRow[]>("SELECT id,closed_through,net_profit_tzs,journal_id,undone,undo_reason,created_at FROM fiscal_closes WHERE undone=0 ORDER BY closed_through DESC LIMIT 1"))[0];
    if (!last || last.journal_id === null) throw new Error("There is no year-end close to reopen.");
    const lock = (await tx.select<Array<{ l: string | null }>>("SELECT locked_through l FROM period_lock WHERE id=1"))[0]?.l ?? null;
    if (lock && lock > last.closed_through) throw new Error(`The period is also locked through ${lock}, later than the year-end close. Move the lock back to ${last.closed_through} first.`);
    const prev = (await tx.select<CloseRow[]>("SELECT id,closed_through,net_profit_tzs,journal_id,undone,undo_reason,created_at FROM fiscal_closes WHERE undone=0 AND id<>? ORDER BY closed_through DESC LIMIT 1", [last.id]))[0];
    await tx.execute("UPDATE period_lock SET locked_through=?,updated_at=CURRENT_TIMESTAMP WHERE id=1", [prev?.closed_through ?? null]);
    const rev = await reverseJournalEntry(last.journal_id, last.closed_through, `Reopen year closed through ${last.closed_through}: ${i.reason.trim()}`, tx, true);
    await tx.execute("UPDATE fiscal_closes SET undone=1,undo_reason=? WHERE id=?", [i.reason.trim(), last.id]);
    await tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('REOPEN_YEAR','fiscal_close',?,?)", [String(last.id), JSON.stringify({ through: last.closed_through, reversal: rev.reversalEntryNumber, lockNow: prev?.closed_through ?? null, reason: i.reason.trim(), userId: i.userId ?? null, netProfit: fmt(Number(last.net_profit_tzs)) })]);
    return { reversalEntryNumber: rev.reversalEntryNumber, lockedThrough: prev?.closed_through ?? null };
  });
}

import { invoke } from "@tauri-apps/api/core";
import { BUSY, retryBusy } from "./dbRetry";

/**
 * Database access.
 *
 * Msingi has ONE SQLite connection and it lives in Rust (src-tauri/src/sqlitedb.rs, with the rules in txgate.rs). Every statement runs on it, one at
 * a time, so a transaction's BEGIN, its statements and its COMMIT cannot reach different connections: there is no pool to pick from.
 * (Before v0.14.6 the app used the Tauri SQL plugin's pool and had to detect and repair a split connection; that detection is gone because it is not needed.)
 *
 * A transaction is a number handed out by Rust (db_begin). Statements that carry the number run inside it; statements that do not wait until it ends.
 * This file still queues calls, so that long saves wait here, without a time limit, instead of timing out in Rust.
 * Code running inside withTransaction() MUST use the `tx` it is given and never call db(), or it would wait for the queue that it is itself holding.
 */
export type Conn = {
  execute(sql: string, params?: unknown[]): Promise<{ rowsAffected: number; lastInsertId?: number }>;
  select<T = unknown>(sql: string, params?: unknown[]): Promise<T>;
};

const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));
async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  try { return await invoke<T>(cmd, args); } catch (e) { throw asError(e); }
}
const clean = (params?: unknown[]) => (params ?? []).map(x => (x === undefined ? null : x));
// View-only sessions (the Accountant role): every statement that is not a read is refused here, whatever the screen offers. The one exception is the
// wrong-password counter, which the lock screen updates for the signed-in user.
let viewOnly = false;
export const setViewOnly = (on: boolean) => { viewOnly = on; };
export const VIEW_ONLY_MESSAGE = "This account can view reports but cannot change anything.";
const READ_ONLY_OK = /^\s*(select|pragma\s+table_info|explain)\b|^\s*update\s+users\s+set\s+failed_count\b/i;
export const isAllowedWhenViewOnly = (sql: string) => READ_ONLY_OK.test(sql);
const exec = (sql: string, params?: unknown[], tx?: number) => {
  if (viewOnly && !isAllowedWhenViewOnly(sql)) return Promise.reject(new Error(VIEW_ONLY_MESSAGE));
  return call<{ rowsAffected: number; lastInsertId: number }>("db_execute", { sql, params: clean(params), tx: tx ?? null });
};
const sel = <T,>(sql: string, params?: unknown[], tx?: number) => call<T>("db_select", { sql, params: clean(params), tx: tx ?? null });

let tail: Promise<unknown> = Promise.resolve();
function queued<T>(job: () => Promise<T>): Promise<T> {
  const run = tail.then(job);
  tail = run.then(() => undefined, () => undefined); // the queue itself never rejects
  return run;
}

// ---- what has gone wrong since Msingi started (shown on the posting-checks page) ----
export type DbProblem = { at: string; what: string };
const problems: DbProblem[] = [];
const note = (what: string) => { problems.push({ at: new Date().toISOString(), what }); if (problems.length > 30) problems.shift(); };
export const dbDiagnostics = () => ({ problems: [...problems] });

const shared: Conn = {
  // A statement that fails with "database is locked" changed nothing, so it is safe to try again a few times (another program may be holding the file).
  execute: (sql, params) => queued(() => retryBusy(() => exec(sql, params))),
  select: <T,>(sql: string, params?: unknown[]) => queued(() => retryBusy(() => sel<T>(sql, params))),
};
export async function db(): Promise<Conn> { return shared; }

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`no answer from the database within ${Math.round(ms / 1000)} seconds`)), ms);
  p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
});

export type DatabaseStatus = {
  /** Did the database layer answer at all? When false, nothing else here is known. */
  reachable: boolean; error?: string;
  /** Number of SQLite connections the app holds. Always 1 by construction; reported by Rust, not guessed. */
  connections: number;
  journalMode: string | null;
  /** null when SQLite's own check could not run (a save was in progress or the layer did not answer). */
  quickCheckOk: boolean | null; quickCheck: string;
  openTransaction: boolean; openTransactionAgeMs: number | null;
  forcedRollbacks: number; rollbackFailures: number; commitFailures: number;
  problems: DbProblem[];
};

/**
 * For the health check. It does NOT go through the queue, so it still answers while a save is stuck, and a failure to answer is reported as a failure
 * (never as "fine"). Everything comes from Rust, which owns the connection.
 */
export async function databaseStatus(): Promise<DatabaseStatus> {
  const base: DatabaseStatus = { reachable: false, connections: 0, journalMode: null, quickCheckOk: null, quickCheck: "", openTransaction: false, openTransactionAgeMs: null, forcedRollbacks: 0, rollbackFailures: 0, commitFailures: 0, problems: [] };
  try {
    const r = await withTimeout(call<Record<string, unknown>>("db_status"), 5000);
    const checks = Array.isArray(r.quickCheck) ? (r.quickCheck as unknown[]).map(String) : null;
    return {
      ...base, reachable: true, connections: Number(r.connections ?? 0),
      journalMode: typeof r.journalMode === "string" ? r.journalMode : null,
      quickCheckOk: checks === null ? null : checks.length === 1 && checks[0] === "ok", quickCheck: (checks ?? []).slice(0, 3).join("; "),
      openTransaction: r.openTransaction === true, openTransactionAgeMs: typeof r.openTransactionAgeMs === "number" ? r.openTransactionAgeMs : null,
      forcedRollbacks: Number(r.forcedRollbacks ?? 0), rollbackFailures: Number(r.rollbackFailures ?? 0), commitFailures: Number(r.commitFailures ?? 0),
      ...dbDiagnostics(),
    };
  } catch (e) { return { ...base, error: asError(e).message, ...dbDiagnostics() }; }
}

const busyMessage = "The database is busy. Another Msingi window or program may have it open. Nothing was saved. Close other copies of Msingi (check Task Manager on Windows), wait a few seconds and try again.";
const UNCONFIRMED = " Msingi could not confirm that the unfinished save was undone; it will be undone automatically within a minute. Wait before trying again.";

/** Asks Rust to end transaction `id`. Rust always leaves it closed (it discards the connection if ROLLBACK itself fails). false = the request did not get through. */
async function abort(id: number): Promise<boolean> {
  try { await call("db_rollback", { tx: id }); return true; }
  catch (e) { note(`Could not confirm rollback of save #${id}: ${asError(e).message.slice(0, 200)}`); return false; }
}
const tidy = (e: unknown, confirmed: boolean): Error => {
  const err = asError(e);
  if (BUSY.test(err.message)) return new Error(busyMessage);
  return confirmed ? err : new Error(err.message + UNCONFIRMED);
};

/** Runs fn inside one transaction on the single connection. Any error rolls everything back. */
export function withTransaction<T>(fn: (tx: Conn) => Promise<T>): Promise<T> {
  return queued(async () => {
    let id: number;
    try { id = await retryBusy(() => call<number>("db_begin")); } // nothing has run yet, so trying again is safe
    catch (e) { throw BUSY.test(String(e)) ? new Error(busyMessage) : e; }
    const tx: Conn = { execute: (sql, params) => exec(sql, params, id), select: <U,>(sql: string, params?: unknown[]) => sel<U>(sql, params, id) };
    let result: T;
    try { result = await fn(tx); }
    catch (e) { const ok = await abort(id); throw tidy(e, ok); }
    try { await call("db_commit", { tx: id }); } // on failure Rust has already rolled back
    catch (e) { const ok = await abort(id); note(`COMMIT failed: ${asError(e).message.slice(0, 200)}`); throw tidy(e, ok); }
    return result;
  });
}

/** Runs fn on `conn` when the caller already holds a transaction, otherwise in a new one. */
export function inTx<T>(conn: Conn | undefined, fn: (tx: Conn) => Promise<T>): Promise<T> { return conn ? fn(conn) : withTransaction(fn); }

/** The id SQLite assigned to a row just inserted through `result`; throws rather than returning a wrong id. */
export function insertedId(result: { lastInsertId?: number }, what: string): number {
  const id = Number(result.lastInsertId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Msingi could not confirm the new ${what} ID. Nothing was saved; please try again.`);
  return id;
}

export async function initialise() {
  const d = await db();
  await d.execute(`CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('income','expense')),
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    amount REAL NOT NULL CHECK(amount > 0),
    payment_method TEXT NOT NULL DEFAULT 'Cash',
    reference TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await d.execute(`CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL
  )`);
  await d.execute(`INSERT OR IGNORE INTO settings(key,value) VALUES ('business_name','My Business'),('currency','TZS')`);
}

export type Tx = { id:number; date:string; kind:"income"|"expense"; category:string; description:string; amount:number; payment_method:string; reference?:string; vat_tzs?:number; vat_treatment?:string; vat_rate?:number; amount_includes_vat?:number };
export async function getTransactions(): Promise<Tx[]> {
  const d = await db();
  return await d.select<Tx[]>(`SELECT t.* FROM transactions t
    WHERE NOT EXISTS (
      SELECT 1 FROM journal_entries j
      WHERE j.source_type='transaction' AND j.source_id=CAST(t.id AS TEXT) AND j.status='reversed'
    )
    ORDER BY t.date DESC, t.id DESC`);
}
export async function addTransaction(tx: Omit<Tx,"id">) {
  const d = await db();
  await d.execute("INSERT INTO transactions(date,kind,category,description,amount,payment_method,reference) VALUES(?,?,?,?,?,?,?)",
    [tx.date,tx.kind,tx.category,tx.description,tx.amount,tx.payment_method,tx.reference || ""]);
}
export async function deleteTransaction(id:number) {
  const d = await db();
  await d.execute("DELETE FROM transactions WHERE id = ?",[id]);
}

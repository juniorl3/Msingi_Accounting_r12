// Stands in for the Tauri `invoke` during tests (Node 22+), modelling the Rust database layer (src-tauri/src/txgate.rs and sqlitedb.rs):
// ONE SQLite connection, a transaction number handed out by db_begin, statements outside the transaction wait for it, stale transactions are rolled back.
// Default: an in-memory database. With MSINGI_STUB_FILE=1 it is a file database, which tests need when the connection is discarded or the program "crashes".
// This is a model of the Rust behaviour written in JavaScript; it proves the JavaScript side, not the Rust code (that has its own tests in src-tauri).
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FILE = process.env.MSINGI_STUB_FILE ? join(mkdtempSync(join(tmpdir(), "msingi-native-")), "msingi.db") : ":memory:";
globalThis.__stubFile = FILE;
const g = globalThis;
const cfg = () => ({ wait: g.__stubWaitMs ?? 300, stale: g.__stubStaleMs ?? 400 });
const S = { conn: null, open: null, next: 1, forced: 0, rollbackFailures: 0, commitFailures: 0, opened: 0 };
g.__stubState = S;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = p => p.map(x => (x === undefined ? null : typeof x === "boolean" ? (x ? 1 : 0) : x));
const BUSY = "database is locked: another save is still in progress. Nothing was saved.";
const NOT_ACTIVE = "This save is no longer active (it was rolled back). Nothing was saved.";

function conn() {
  if (g.__stubFailNextLoad) { g.__stubFailNextLoad = false; throw "boom: could not open the database"; }
  if (!S.conn) {
    S.conn = new DatabaseSync(FILE);
    S.conn.exec("PRAGMA busy_timeout = 8000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
    S.opened++;
  }
  return S.conn;
}
const inTx = () => !!S.conn && S.conn.isTransaction;
function endOpen() {
  if (inTx()) {
    try { if (g.__stubFailRollback) throw new Error("disk I/O error"); S.conn.exec("ROLLBACK"); }
    catch { S.rollbackFailures++; try { S.conn.close(); } catch { /* already closed */ } S.conn = null; } // discarding the connection rolls back
  }
  S.open = null;
}
async function acquire(want) {
  const deadline = Date.now() + cfg().wait;
  for (;;) {
    const o = S.open;
    if (!o) { if (want == null) return; throw NOT_ACTIVE; }
    if (want != null) { if (o.id === want) return; throw NOT_ACTIVE; }
    if (Date.now() - o.since >= cfg().stale) { S.forced++; endOpen(); continue; }
    if (Date.now() >= deadline) throw BUSY;
    await sleep(5);
  }
}
function checkSql(sql) {
  const first = (sql.trimStart().match(/^[A-Za-z]+/) || [""])[0].toLowerCase();
  if (["begin", "commit", "end", "rollback", "savepoint", "release"].includes(first)) throw "Transactions are controlled by Msingi itself; a statement may not begin, commit or roll back one.";
  if (!first) throw "Empty SQL statement.";
}
function afterStatement(tx) {
  if (tx != null && !inTx()) S.open = null;                       // SQLite ended it by itself
  if (tx == null && inTx()) { endOpen(); throw "That statement left a transaction open, so it was rolled back. Nothing was saved."; }
}
const text = e => (e instanceof Error ? e.message : String(e));

const commands = {
  async db_execute({ sql, params = [], tx = null }) {
    checkSql(sql); await acquire(tx);
    try {
      if (g.__stubSqlFault && g.__stubSqlFault.test(sql)) { const f = g.__stubSqlFault; g.__stubSqlFault = null; if (f.autoRollback && inTx()) conn().exec("ROLLBACK"); throw "database or disk is full"; }
      const c = conn();
      if (!params.length) c.exec(sql); else c.prepare(sql).all(...norm(params));
      const r = c.prepare("SELECT changes() c, last_insert_rowid() id").get();
      return { rowsAffected: Number(r.c), lastInsertId: Number(r.id) };
    } catch (e) { throw text(e); } finally { afterStatement(tx); }
  },
  async db_select({ sql, params = [], tx = null }) {
    checkSql(sql); await acquire(tx);
    try { return conn().prepare(sql).all(...norm(params)).map(r => ({ ...r })); } catch (e) { throw text(e); } finally { afterStatement(tx); }
  },
  async db_begin() {
    await acquire(null);
    try { if (g.__stubFailBegin) throw new Error("database is locked"); conn().exec("BEGIN IMMEDIATE"); } catch (e) { throw text(e); }
    const id = S.next++; S.open = { id, since: Date.now() }; return id;
  },
  async db_commit({ tx }) {
    await acquire(tx);
    try { if (g.__stubFailCommit) throw new Error("disk I/O error."); conn().exec("COMMIT"); S.open = null; }
    catch (e) { S.commitFailures++; endOpen(); throw `${text(e)} Nothing was saved.`; }
  },
  async db_rollback({ tx }) { if (S.open && S.open.id === tx) endOpen(); },
  async db_status() {
    const base = { connections: 1, inspected: true, openTransaction: !!S.open, openTransactionAgeMs: S.open ? Date.now() - S.open.since : null, forcedRollbacks: S.forced, rollbackFailures: S.rollbackFailures, commitFailures: S.commitFailures };
    if (g.__stubStatusHangs) await new Promise(() => {});
    if (S.open) return base;
    const c = conn();
    return { ...base, journalMode: c.prepare("PRAGMA journal_mode").get().journal_mode, quickCheck: c.prepare("PRAGMA quick_check").all().map(r => r.quick_check), opened: S.opened };
  },
};
/** Simulates the program dying: the connection vanishes with nothing committed, and the next start has a fresh gate. */
g.__stubCrash = () => { try { S.conn?.close(); } catch { /* gone */ } S.conn = null; S.open = null; };

export async function invoke(cmd, args = {}) {
  const f = commands[cmd];
  if (!f) throw `Command ${cmd} not found`;
  return f(args);
}

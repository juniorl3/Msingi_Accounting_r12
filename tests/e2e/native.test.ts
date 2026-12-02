// The JavaScript side of the Rust-owned database connection, run against a JavaScript model of the Rust layer (tests/e2e/stub-core.mjs).
// It does NOT prove the Rust code: that is tested in src-tauri (cargo test) and, with the real plugin-free build, by WINDOWS_ACCEPTANCE_TEST.md.
process.env.MSINGI_STUB_FILE = "1";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
const g = globalThis as any;
const D: any = await import(new URL("../../src/db.ts", import.meta.url).pathname);
const core: any = await import(new URL("./stub-core.mjs", import.meta.url).pathname);
const S = () => g.__stubState;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// 1. a failed first open is not remembered for ever
g.__stubFailNextLoad = true;
await assert.rejects(D.db().then((d: any) => d.select("SELECT 1 AS x")), /boom/);
assert.deepEqual(await (await D.db()).select("SELECT 1 AS x"), [{ x: 1 }], "the next call opens the database again");
const d = await D.db();
await d.execute("CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)");
const rows = async () => (await d.select("SELECT v FROM t ORDER BY id")).map((x: any) => x.v);
const count = async () => (await rows()).length;

// 2. a transaction's statements all carry its number, and the data commits together
const r = await D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('a')"); await tx.execute("INSERT INTO t(v) VALUES('b')"); return (await tx.select("SELECT COUNT(*) n FROM t"))[0].n; });
assert.equal(r, 2); assert.deepEqual(await rows(), ["a", "b"]);
assert.equal(S().open, null, "nothing is left open");

// 3. a failing transaction rolls everything back, and the error is the caller's own
await assert.rejects(D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('c')"); throw new Error("stop"); }), /^Error: stop$/);
assert.deepEqual(await rows(), ["a", "b"]);

// 4. two saves started together never interleave, and an ordinary write made meanwhile waits its turn
const order: string[] = [];
const save = (name: string) => D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES(?)", [name + "1"]); await sleep(30); await tx.execute("INSERT INTO t(v) VALUES(?)", [name + "2"]); order.push(name); });
await Promise.all([save("x"), save("y"), d.execute("INSERT INTO t(v) VALUES('plain')")]);
assert.deepEqual((await rows()).slice(2), ["x1", "x2", "y1", "y2", "plain"], "queued in order, never interleaved");
const base = (await rows()).length;

// 5. the Rust rules, called without the JavaScript queue: outside statements wait and then give up; wrong or ended numbers are refused
g.__stubWaitMs = 150;
const id = await core.invoke("db_begin");
await assert.rejects(core.invoke("db_execute", { sql: "INSERT INTO t(v) VALUES('outsider')", params: [], tx: null }), /database is locked/);
await assert.rejects(core.invoke("db_begin"), /database is locked/);
await assert.rejects(core.invoke("db_execute", { sql: "INSERT INTO t(v) VALUES('forged')", params: [], tx: id + 100 }), /no longer active/);
await core.invoke("db_rollback", { tx: id });
await assert.rejects(core.invoke("db_execute", { sql: "INSERT INTO t(v) VALUES('late')", params: [], tx: id }), /no longer active/);
await core.invoke("db_rollback", { tx: id }); // a second rollback is harmless
await assert.rejects(d.execute("BEGIN"), /controlled by Msingi/);
await assert.rejects(d.execute("COMMIT"), /controlled by Msingi/);
assert.equal(await count(), base, "none of those statements was applied");

// 6. a save abandoned by a window that vanished is rolled back, and the next save works
g.__stubWaitMs = 2000; g.__stubStaleMs = 150;
const lost = await core.invoke("db_begin");
await core.invoke("db_execute", { sql: "INSERT INTO t(v) VALUES('abandoned')", params: [], tx: lost });
await sleep(200);
await D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('after-abandon')"); });
assert.equal(S().forced, 1); assert.ok(!(await rows()).includes("abandoned")); assert.ok((await rows()).includes("after-abandon"));
g.__stubWaitMs = 300; g.__stubStaleMs = 400;

// 7. COMMIT fails: nothing is saved, the person is told, the failure is counted, the next save works
g.__stubFailCommit = true;
await assert.rejects(D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('nocommit')"); }), /Nothing was saved/);
g.__stubFailCommit = false;
assert.ok(!(await rows()).includes("nocommit")); assert.equal(S().commitFailures, 1); assert.equal(S().open, null);
assert.match(D.dbDiagnostics().problems.at(-1).what, /COMMIT failed/);
await D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('ok7')"); });

// 8. ROLLBACK itself fails: the connection is discarded (SQLite rolls back when it closes), a new one is opened, nothing half-saved remains
const opened0 = S().opened; g.__stubFailRollback = true;
await assert.rejects(D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('halfway')"); throw new Error("stop8"); }), /stop8/);
g.__stubFailRollback = false;
assert.equal(S().rollbackFailures, 1); assert.equal(S().conn, null, "the connection was discarded");
assert.ok(!(await rows()).includes("halfway")); assert.equal(S().opened, opened0 + 1, "a fresh connection was opened");
await D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('ok8')"); });

// 9. SQLite ends the transaction by itself (a full disk, say): the rest of the save is refused instead of running unprotected
g.__stubSqlFault = Object.assign(/INSERT INTO t\(v\) VALUES\('second'\)/, { autoRollback: true });
await assert.rejects(D.withTransaction(async (tx: any) => {
  await tx.execute("INSERT INTO t(v) VALUES('first')");
  await tx.execute("INSERT INTO t(v) VALUES('second')");
}), /disk is full/);
assert.ok(!(await rows()).includes("first"), "the first statement went with the rollback");
await assert.rejects(D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('p')"); g.__stubSqlFault = Object.assign(/'q'/, { autoRollback: true }); try { await tx.execute("INSERT INTO t(v) VALUES('q')"); } catch { /* the program carries on after the error */ } await tx.execute("INSERT INTO t(v) VALUES('r')"); }), /no longer active/);
assert.ok(!(await rows()).some(v => ["p", "q", "r"].includes(v)), "nothing from that save, including the statement after the failure, was written");

// 10. another program holds the file's write lock for a moment: the save waits and then succeeds
const outside = new DatabaseSync(g.__stubFile); outside.exec("BEGIN IMMEDIATE");
setTimeout(() => outside.exec("COMMIT"), 600);
await D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('after-outside-lock')"); });
outside.close(); assert.ok((await rows()).includes("after-outside-lock"));

// 11. the program dies in the middle of a save: after a restart committed data is intact, the unfinished write is gone, and saving works
const before = await rows();
const dying = await core.invoke("db_begin"); await core.invoke("db_execute", { sql: "INSERT INTO t(v) VALUES('crash')", params: [], tx: dying });
g.__stubCrash();
assert.deepEqual(await rows(), before);
await D.withTransaction(async (tx: any) => { await tx.execute("INSERT INTO t(v) VALUES('after-restart')"); });
assert.equal((await rows()).at(-1), "after-restart");

// 12. a statement can still return rows or change settings through execute (PRAGMA), and parameters of every kind arrive intact
await d.execute("PRAGMA foreign_keys = ON");
await d.execute("CREATE TABLE p(a INTEGER, b REAL, c TEXT, d INTEGER)");
await d.execute("INSERT INTO p VALUES(?,?,?,?)", [5, 1.5, "x'y", undefined]);
await d.execute("INSERT INTO p VALUES(?,?,?,?)", [true, 2, "é", null]);
assert.deepEqual(await d.select("SELECT a,b,c,d FROM p ORDER BY rowid"), [{ a: 5, b: 1.5, c: "x'y", d: null }, { a: 1, b: 2, c: "é", d: null }]);
const ins = await d.execute("INSERT INTO t(v) VALUES('idcheck')"); assert.ok(ins.lastInsertId > 0); assert.equal(ins.rowsAffected, 1);
assert.equal(D.insertedId(ins, "row"), ins.lastInsertId);

// 13. the health report: from Rust, never from a guess
const st = await D.databaseStatus();
assert.equal(st.reachable, true); assert.equal(st.connections, 1); assert.equal(st.quickCheckOk, true); assert.equal(st.journalMode, "wal");
assert.equal(st.rollbackFailures, 1); assert.equal(st.commitFailures, 1); assert.equal(st.forcedRollbacks, 1, "earlier trouble in this session is on the record");

// 14. the health check never waits behind a save, and reports a stuck one
const stuck = await core.invoke("db_begin"); const t0 = Date.now();
const st2 = await D.databaseStatus();
assert.ok(Date.now() - t0 < 500, "answered at once while a save was open");
assert.equal(st2.openTransaction, true); assert.equal(st2.quickCheckOk, null, "SQLite's check is not run during a save, and that is said, not assumed");
await core.invoke("db_rollback", { tx: stuck });

// 15. if the layer does not answer, that is a failure of the check, not a pass
g.__stubStatusHangs = true;
const st3 = await D.databaseStatus();
g.__stubStatusHangs = false;
assert.equal(st3.reachable, false); assert.match(st3.error, /no answer/); assert.equal(st3.connections, 0);

console.log("native db tests passed");

# Milestone v0.14.6 — One Rust-owned database connection

Replaces the Tauri SQL plugin's connection pool, the cause behind the "database is busy / locked" failures, with a single SQLite connection owned by Rust. **Status: written and partly tested; NOT built with the real Rust crates and NOT run on Windows or Mac. Do not call the busy problem resolved until the Windows acceptance tests pass.** No tables or data change; the same `msingi.db` file is opened.

## What changed
| Before (v0.14.5) | Now (v0.14.6) |
|---|---|
| `@tauri-apps/plugin-sql` / `tauri-plugin-sql`: a pool of up to 10 connections; BEGIN, statements and COMMIT were separate calls that could land on different connections. JavaScript tried to detect and repair a split. | `rusqlite` in Rust: **one connection**, opened on first use. There is no pool to split, so detection and repair code was deleted. |
| Transaction = JavaScript queue + marker-table probes + pool resets. | Transaction = a number from `db_begin`. Statements carrying the number run inside it; statements without it wait until it ends (15 s, then a "busy" message). Wrong or ended numbers are refused. |
| A save abandoned by a vanished window could block every later write until restart. | A save open longer than 45 s is rolled back when something else needs the database. |
| If SQLite ended a transaction by itself (disk full), later statements could autocommit. | Rust asks SQLite whether it is still in a transaction after every statement; if not, the rest of that save is refused. |
| A failed ROLLBACK was hard to tell from success. | A failed ROLLBACK discards the connection (SQLite rolls back when a connection closes) and opens a new one. |
| `BEGIN`/`COMMIT`/`ROLLBACK`/`SAVEPOINT` could be sent as ordinary statements. | Refused; only `db_begin`, `db_commit`, `db_rollback` control transactions. |

Files: `src-tauri/src/txgate.rs` (the rules, standard library only), `src-tauri/src/sqlitedb.rs` (rusqlite and JSON conversion), `src-tauri/src/lib.rs` (six commands: `db_execute`, `db_select`, `db_begin`, `db_commit`, `db_rollback`, `db_status`), `src/db.ts` (rewritten, same exports apart from `poolIsSingle`, removed). The SQL plugin and its permissions were removed from `Cargo.toml`, `package.json`, `lib.rs` and `capabilities/default.json`. The JavaScript queue stays so that a long save waits in the app without a time limit.

## "Every transaction uses the same connection"
By construction, not by detection: the app holds one `Connection`. The remaining ways to lose a transaction are covered by the gate rules above. What this does **not** cover: a second program or a second copy of Msingi opening the file (SQLite's file lock and the 8-second `busy_timeout` still apply; single-instance protection from v0.14.5 is unchanged).

## The two health-check defects
You asked me to correct "both health-check defects identified above". I could not find a list of two earlier in this conversation, so I fixed the two I can show in the v0.14.5 code. If you meant different ones, tell me which.
1. **A failed probe counted as healthy.** `poolIsSingle` returned true for any error except "no such table", so a broken connection passed. Now the layer must answer, the connection count comes from Rust, and **no answer is a failed check**, not a pass.
2. **The check could hang or throw exactly when needed.** `databaseStatus` queued behind a stuck save, so the page never answered while a save was stuck, and an unopenable database threw instead of reporting. Now it skips the queue, has a 5-second limit, reports "a save has been open for N s (too long)", says plainly when SQLite's own check could not run, and counts abandoned saves, rollback problems and failed commits since start as failures.

## Lockfiles
Done in the follow-up zip: `package-lock.json` and `src-tauri/Cargo.lock` from your first v0.14.6 build are included. They resolve `rusqlite` 0.32.1 with no SQL plugin or `sqlx`, and `tauri` 2.12.7 against `@tauri-apps/api` 2.12.5 (same minor version). `tests/release.test.ts` now fails if either file is from another version, still lists the SQL plugin, or the two Tauri halves drift apart. A lockfile proves the dependencies resolved, not that the code compiled or runs. Keep both files, and commit them with every release.

## What was verified, and how
- **Rust, real compiler:** `txgate.rs` compiled with `rustc` and its 13 tests pass (ordering, waiting, giving up, abandoned saves, failed commit, failed rollback, SQLite ending a save by itself, status while busy, panic safety); `backup.rs` 8 tests pass including the new database-folder choice.
- **Rust, not real:** `sqlitedb.rs` and `lib.rs` were never compiled with the real `rusqlite`, `serde_json` or Tauri. `sqlitedb.rs` was type-checked only against small stand-ins I wrote from memory of those APIs, so a mismatch with the real crates is possible. Expect a possible compile fix on the first build; send me the error.
- **JavaScript:** `npm test` and `npm run test:e2e` pass against a JavaScript model of the Rust layer (`tests/e2e/stub-core.mjs`), covering both the new rules and every earlier e2e scenario. I deliberately broke the code three ways (statements losing their transaction number, no rollback on error, health check passing when silent) and the tests failed each time.
- **Not verified:** nothing ran on Windows or macOS with the real build; the old database file opened by rusqlite (data types come back the same as before in the model, not on a real file); SQLite compile time on a first build (it is built from source).

## Risks to know
- **No fallback to the plugin.** If the build or the acceptance tests fail, go back to `Msingi_Accounting_v0.14.5_Database_Reliability_r5.zip`; it reads the same data file.
- **Database folder.** The old plugin used the app config folder. Rust looks for an existing `msingi.db` there first, then in the app data folders, and uses the first it finds, so existing data should be found on Windows and macOS. Check this first (acceptance test B).
- First build compiles SQLite and takes longer.

## Next steps
1. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib`.
2. Run `WINDOWS_ACCEPTANCE_TEST.md`, now including section G, on a copy of real data.

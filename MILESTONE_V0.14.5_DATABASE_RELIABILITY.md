# Milestone v0.14.5 — Database reliability and release hygiene

Response to the "v0.14.2 Windows Error Inspection Report" (GTN Global Network), checked against the v0.14.4 source. **Status: improved and tested against a model; NOT certified. The database-busy problem must not be described as resolved until the Windows acceptance tests (WINDOWS_ACCEPTANCE_TEST.md) pass on a real PC.** No tables or data change.

## Findings, checked against v0.14.4

| Report item | Confirmed? | What v0.14.5 does |
|---|---|---|
| **1. Transaction connection pinning** (critical) | **Confirmed as a risk.** `db.ts` sends BEGIN, the writes and COMMIT as separate plugin calls; nothing in the code can force them onto one pooled connection. | **Mitigated, not eliminated.** (a) Before each transaction Msingi checks that all calls reach one connection and rebuilds the pool if not (v0.14.4). (b) New: the same check is repeated right after BEGIN, before any data is touched; if the connection changed, the save is rolled back and repeated once on a clean connection. (c) Because BEGIN IMMEDIATE takes the write lock at once, a statement that reaches another connection fails rather than saving on its own, so a split save ends in an error and rollback, not half-saved data. **Not done:** true pinning needs a Rust-side single-connection layer in place of the plugin's pool. I cannot compile or run Rust here, so I did not write it blind; see "Next step". |
| Busy timeout / WAL / retry / queue | Confirmed present (8 s timeout, WAL, 6 retries, queue). The timeout is set with a PRAGMA, so it applies to the connection that ran it. | Unchanged. Retries are used only where nothing has been written (statement refused, BEGIN refused). A larger timeout was not used as a substitute. |
| **2. Windows compatibility** (script, Node, MSVC target, NSIS/MSI, WebView2) | Reported Good; not re-verified. | Unchanged. Code signing remains outstanding. |
| **Version-label inconsistency** | **Confirmed:** BUILD_WINDOWS.bat and RUN_MINGI.bat said v0.13.9; the Mac script named the DMG v0.13.5. | Labels corrected; the Mac DMG name now comes from package.json. `tests/release.test.ts` fails if a launcher names another version or loses its Windows line endings. |
| **3. Testing gaps** | **Confirmed:** no real Tauri plugin or Windows test exists; e2e uses in-memory SQLite. | Added a model of the plugin's pool (`tests/e2e/pool.test.ts`) and data-integrity tests (below). These do **not** prove the real plugin behaves; the report's warning stands. Acceptance checklist added. |
| **4A. No package-lock.json** | **Confirmed.** I cannot create one offline. | BUILD_WINDOWS.bat now creates it on the first build (as the Mac builder already did) and then uses `npm ci`. **Keep the generated file** and put it with the source. |
| **4B. CI does not run e2e** | **Confirmed.** | Both workflows now run `npm test` and `npm run test:e2e` (they also ran a file glob that would have broken on the new pool test). |
| **4C. Rollback errors suppressed** | **Confirmed.** | A failed ROLLBACK, or one that reached the wrong connection, now resets the pool (discarding any open transaction), is counted, is added to the error the person sees, and is shown in the new "Database connection is healthy" check. |
| **Scope 3: process protection** | Already present: `tauri-plugin-single-instance` (lib.rs); a second launch focuses the first window. | Unchanged; not verified on Windows. |
| **Scope 4: data-integrity tests** | Partly present. | Added: failed save rolls back; rollback failure; connection changes as a save begins; crash in the middle of a save then restart; the same action submitted twice at once (journal reversal, bank reconciliation, year-end close, item import) takes effect once. |
| **Scope 6: Windows acceptance testing** | Cannot be done from here. | `WINDOWS_ACCEPTANCE_TEST.md`. |

## New in the app
- **Database connection is healthy** (Compare, reconcile & checks > Ledger posting checks, also in Financial reports): one connection, journal mode, SQLite's own quick check, and how many connection resets and rollback problems have happened since Msingi started. A rollback problem shows as a failed check.

## Tests added (all passing here)
`tests/release.test.ts`; in `tests/e2e/pool.test.ts`: rollback failure, split at BEGIN, crash and restart, health report; in `tests/e2e/run.test.ts`: double-submit of reversal, reconciliation, year-end close and import. Run with `npm test` and `npm run test:e2e` (Node 22+).

## Next step (not done)
Replace the plugin's pool with one dedicated connection owned by Rust (a small set of commands for execute, select and a transaction that runs all its statements on that connection). This is the only change that removes the cause. It needs the Rust toolchain, a Windows build and the acceptance tests, so it should be its own release.

## Installer and signing (added after delivery)
See WINDOWS_INSTALLER_AND_SIGNING.md: optional signing switch, signature/checksum report, install test. Prepared only; no certificate, no signed installer, nothing run on Windows.

## Not verified
Everything above runs against Node's in-memory or file SQLite, not the Tauri plugin on Windows. Layout changes from v0.14.4 are still unseen on a screen.
